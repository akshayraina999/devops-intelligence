package kubernetes

import (
	"context"
	"net/url"
	"sort"
	"strings"
	"sync"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	kubeclient "k8s.io/client-go/kubernetes"
)

type TopologyNode struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Namespace string `json:"namespace,omitempty"`
	Status    string `json:"status,omitempty"`
	Detail    string `json:"detail,omitempty"`
}

type TopologyEdge struct {
	Source   string `json:"source"`
	Target   string `json:"target"`
	Relation string `json:"relation"`
	Detail   string `json:"detail,omitempty"`
}

type ServiceTopology struct {
	Namespace string         `json:"namespace,omitempty"`
	Nodes     []TopologyNode `json:"nodes"`
	Edges     []TopologyEdge `json:"edges"`
}

// GetServiceTopology builds a strictly read-only service dependency graph
// across Ingresses, Services, Workloads, and non-sensitive config/service refs.
func GetServiceTopology(ctx context.Context, client kubeclient.Interface, namespace string) (ServiceTopology, error) {
	var (
		services    *corev1.ServiceList
		ingresses   *networkingv1.IngressList
		deployments []WorkloadInfo
		stateful    []WorkloadInfo
		depsList    []WorkloadInfo
		svcErr      error
		depErr      error
		stsErr      error
		wg          sync.WaitGroup
	)

	wg.Add(4)
	go func() {
		defer wg.Done()
		services, svcErr = client.CoreV1().Services(namespace).List(ctx, metav1.ListOptions{})
	}()
	go func() {
		defer wg.Done()
		ingresses, _ = client.NetworkingV1().Ingresses(namespace).List(ctx, metav1.ListOptions{})
	}()
	go func() {
		defer wg.Done()
		deployments, depErr = ListDeployments(ctx, client, namespace)
	}()
	go func() {
		defer wg.Done()
		stateful, stsErr = ListStatefulSets(ctx, client, namespace)
	}()
	wg.Wait()

	if svcErr != nil {
		return ServiceTopology{}, svcErr
	}
	if depErr != nil {
		return ServiceTopology{}, depErr
	}

	depsList = append(depsList, deployments...)
	if stsErr == nil {
		depsList = append(depsList, stateful...)
	}

	// Fetch raw Deployments/StatefulSets specs only when needed to map Env/Config/Secret names (never values).
	rawDeployments, _ := client.AppsV1().Deployments(namespace).List(ctx, metav1.ListOptions{})
	rawStatefulSets, _ := client.AppsV1().StatefulSets(namespace).List(ctx, metav1.ListOptions{})

	nodeMap := make(map[string]TopologyNode)
	edgeMap := make(map[string]TopologyEdge)

	addNode := func(node TopologyNode) {
		if _, exists := nodeMap[node.ID]; !exists {
			nodeMap[node.ID] = node
		}
	}
	addEdge := func(edge TopologyEdge) {
		key := edge.Source + "|" + edge.Relation + "|" + edge.Target
		if _, exists := edgeMap[key]; !exists {
			edgeMap[key] = edge
		}
	}

	workloadByKey := make(map[string]WorkloadInfo)
	for _, wl := range depsList {
		id := wl.Kind + ":" + wl.Namespace + "/" + wl.Name
		workloadByKey[id] = wl
		addNode(TopologyNode{
			ID:        id,
			Kind:      wl.Kind,
			Name:      wl.Name,
			Namespace: wl.Namespace,
			Status:    wl.Status,
			Detail:    strings.Join(wl.Images, ", "),
		})
	}

	serviceIDByLookup := make(map[string]string)
	if services != nil {
		for _, svc := range services.Items {
			svcID := "Service:" + svc.Namespace + "/" + svc.Name
			serviceIDByLookup[svc.Namespace+"/"+svc.Name] = svcID
			serviceIDByLookup[svc.Name] = svcID
			addNode(TopologyNode{
				ID:        svcID,
				Kind:      "Service",
				Name:      svc.Name,
				Namespace: svc.Namespace,
				Status:    string(svc.Spec.Type),
				Detail:    svc.Spec.ClusterIP,
			})

			// Match service selector against workload labels / names.
			for _, wl := range depsList {
				if wl.Namespace != svc.Namespace || len(svc.Spec.Selector) == 0 || len(wl.Selector) == 0 {
					continue
				}
				if labelsMatch(svc.Spec.Selector, wl.Selector) {
					wlID := wl.Kind + ":" + wl.Namespace + "/" + wl.Name
					addEdge(TopologyEdge{
						Source:   svcID,
						Target:   wlID,
						Relation: "routes_to",
					})
				}
			}
		}
	}

	if ingresses != nil {
		for _, ing := range ingresses.Items {
			ingID := "Ingress:" + ing.Namespace + "/" + ing.Name
			addNode(TopologyNode{
				ID:        ingID,
				Kind:      "Ingress",
				Name:      ing.Name,
				Namespace: ing.Namespace,
				Status:    "Active",
			})
			for _, rule := range ing.Spec.Rules {
				if rule.HTTP == nil {
					continue
				}
				for _, path := range rule.HTTP.Paths {
					if path.Backend.Service != nil {
						targetSvc := path.Backend.Service.Name
						targetID := "Service:" + ing.Namespace + "/" + targetSvc
						addNode(TopologyNode{
							ID:        targetID,
							Kind:      "Service",
							Name:      targetSvc,
							Namespace: ing.Namespace,
						})
						addEdge(TopologyEdge{
							Source:   ingID,
							Target:   targetID,
							Relation: "exposes",
							Detail:   rule.Host + path.Path,
						})
					}
				}
			}
		}
	}

	inspectPodSpec := func(wlID, wlNamespace string, spec corev1.PodSpec) {
		for _, v := range spec.Volumes {
			if v.ConfigMap != nil && v.ConfigMap.Name != "" {
				cmID := "ConfigMap:" + wlNamespace + "/" + v.ConfigMap.Name
				addNode(TopologyNode{ID: cmID, Kind: "ConfigMap", Name: v.ConfigMap.Name, Namespace: wlNamespace, Status: "Referenced"})
				addEdge(TopologyEdge{Source: wlID, Target: cmID, Relation: "mounts_config"})
			}
			if v.Secret != nil && v.Secret.SecretName != "" {
				secID := "Secret:" + wlNamespace + "/" + v.Secret.SecretName
				addNode(TopologyNode{ID: secID, Kind: "Secret", Name: v.Secret.SecretName, Namespace: wlNamespace, Status: "Referenced (redacted)"})
				addEdge(TopologyEdge{Source: wlID, Target: secID, Relation: "mounts_secret"})
			}
			if v.PersistentVolumeClaim != nil && v.PersistentVolumeClaim.ClaimName != "" {
				pvcID := "PVC:" + wlNamespace + "/" + v.PersistentVolumeClaim.ClaimName
				addNode(TopologyNode{ID: pvcID, Kind: "PVC", Name: v.PersistentVolumeClaim.ClaimName, Namespace: wlNamespace})
				addEdge(TopologyEdge{Source: wlID, Target: pvcID, Relation: "uses_storage"})
			}
		}

		for _, c := range spec.Containers {
			for _, envFrom := range c.EnvFrom {
				if envFrom.ConfigMapRef != nil && envFrom.ConfigMapRef.Name != "" {
					cmID := "ConfigMap:" + wlNamespace + "/" + envFrom.ConfigMapRef.Name
					addNode(TopologyNode{ID: cmID, Kind: "ConfigMap", Name: envFrom.ConfigMapRef.Name, Namespace: wlNamespace, Status: "Referenced"})
					addEdge(TopologyEdge{Source: wlID, Target: cmID, Relation: "reads_config"})
				}
				if envFrom.SecretRef != nil && envFrom.SecretRef.Name != "" {
					secID := "Secret:" + wlNamespace + "/" + envFrom.SecretRef.Name
					addNode(TopologyNode{ID: secID, Kind: "Secret", Name: envFrom.SecretRef.Name, Namespace: wlNamespace, Status: "Referenced (redacted)"})
					addEdge(TopologyEdge{Source: wlID, Target: secID, Relation: "reads_secret"})
				}
			}

			for _, env := range c.Env {
				if env.ValueFrom != nil {
					if env.ValueFrom.ConfigMapKeyRef != nil && env.ValueFrom.ConfigMapKeyRef.Name != "" {
						cmID := "ConfigMap:" + wlNamespace + "/" + env.ValueFrom.ConfigMapKeyRef.Name
						addNode(TopologyNode{ID: cmID, Kind: "ConfigMap", Name: env.ValueFrom.ConfigMapKeyRef.Name, Namespace: wlNamespace, Status: "Referenced"})
						addEdge(TopologyEdge{Source: wlID, Target: cmID, Relation: "reads_config", Detail: env.Name})
					}
					if env.ValueFrom.SecretKeyRef != nil && env.ValueFrom.SecretKeyRef.Name != "" {
						secID := "Secret:" + wlNamespace + "/" + env.ValueFrom.SecretKeyRef.Name
						addNode(TopologyNode{ID: secID, Kind: "Secret", Name: env.ValueFrom.SecretKeyRef.Name, Namespace: wlNamespace, Status: "Referenced (redacted)"})
						addEdge(TopologyEdge{Source: wlID, Target: secID, Relation: "reads_secret", Detail: env.Name})
					}
					continue
				}

				// Never parse secret-named env vars; only look at endpoint/service host pointers.
				upperName := strings.ToUpper(env.Name)
				if strings.Contains(upperName, "SECRET") || strings.Contains(upperName, "TOKEN") || strings.Contains(upperName, "PASSWORD") || strings.Contains(upperName, "KEY") {
					continue
				}
				if env.Value != "" && (strings.HasSuffix(upperName, "_URL") || strings.HasSuffix(upperName, "_HOST") || strings.HasSuffix(upperName, "_ADDR")) {
					host := extractServiceHost(env.Value)
					if host == "" {
						continue
					}
					if targetID, ok := resolveHostToServiceID(host, wlNamespace, serviceIDByLookup); ok && targetID != wlID {
						addEdge(TopologyEdge{Source: wlID, Target: targetID, Relation: "calls", Detail: env.Name})
					}
				}
			}
		}
	}

	if rawDeployments != nil {
		for _, dep := range rawDeployments.Items {
			inspectPodSpec("Deployment:"+dep.Namespace+"/"+dep.Name, dep.Namespace, dep.Spec.Template.Spec)
		}
	}
	if rawStatefulSets != nil {
		for _, sts := range rawStatefulSets.Items {
			inspectPodSpec("StatefulSet:"+sts.Namespace+"/"+sts.Name, sts.Namespace, sts.Spec.Template.Spec)
		}
	}

	nodes := make([]TopologyNode, 0, len(nodeMap))
	for _, n := range nodeMap {
		nodes = append(nodes, n)
	}
	sort.Slice(nodes, func(i, j int) bool {
		if nodes[i].Kind != nodes[j].Kind {
			return nodes[i].Kind < nodes[j].Kind
		}
		return nodes[i].ID < nodes[j].ID
	})

	edges := make([]TopologyEdge, 0, len(edgeMap))
	for _, e := range edgeMap {
		edges = append(edges, e)
	}
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].Source != edges[j].Source {
			return edges[i].Source < edges[j].Source
		}
		return edges[i].Target < edges[j].Target
	})

	return ServiceTopology{
		Namespace: namespace,
		Nodes:     nodes,
		Edges:     edges,
	}, nil
}

func labelsMatch(selector map[string]string, target map[string]string) bool {
	for k, v := range selector {
		if target[k] != v {
			return false
		}
	}
	return true
}

func extractServiceHost(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.Contains(trimmed, "://") {
		if u, err := url.Parse(trimmed); err == nil && u.Hostname() != "" {
			return u.Hostname()
		}
	}
	if idx := strings.Index(trimmed, ":"); idx > 0 {
		trimmed = trimmed[:idx]
	}
	if strings.ContainsAny(trimmed, " /") {
		return ""
	}
	return trimmed
}

func resolveHostToServiceID(host string, currentNamespace string, lookup map[string]string) (string, bool) {
	parts := strings.Split(strings.ToLower(host), ".")
	if len(parts) >= 2 {
		if id, ok := lookup[parts[1]+"/"+parts[0]]; ok {
			return id, true
		}
	}
	if id, ok := lookup[currentNamespace+"/"+strings.ToLower(host)]; ok {
		return id, true
	}
	if id, ok := lookup[strings.ToLower(host)]; ok {
		return id, true
	}
	return "", false
}
