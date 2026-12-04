package kubernetes

import (
	"context"
	"encoding/json"
	"sort"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	kubeclient "k8s.io/client-go/kubernetes"
)

type NodeResourceUsage struct {
	Name                   string `json:"name"`
	CPUCapacityMillis      int64  `json:"cpu_capacity_millis"`
	CPUAllocatableMillis   int64  `json:"cpu_allocatable_millis"`
	CPURequestsMillis      int64  `json:"cpu_requests_millis"`
	CPULimitsMillis        int64  `json:"cpu_limits_millis"`
	CPUUsageMillis         *int64 `json:"cpu_usage_millis,omitempty"`
	MemoryCapacityBytes    int64  `json:"memory_capacity_bytes"`
	MemoryAllocatableBytes int64  `json:"memory_allocatable_bytes"`
	MemoryRequestsBytes    int64  `json:"memory_requests_bytes"`
	MemoryLimitsBytes      int64  `json:"memory_limits_bytes"`
	MemoryUsageBytes       *int64 `json:"memory_usage_bytes,omitempty"`
}

type PodResourceUsage struct {
	Name                string `json:"name"`
	Namespace           string `json:"namespace"`
	NodeName            string `json:"node_name,omitempty"`
	CPURequestsMillis   int64  `json:"cpu_requests_millis"`
	CPULimitsMillis     int64  `json:"cpu_limits_millis"`
	CPUUsageMillis      *int64 `json:"cpu_usage_millis,omitempty"`
	MemoryRequestsBytes int64  `json:"memory_requests_bytes"`
	MemoryLimitsBytes   int64  `json:"memory_limits_bytes"`
	MemoryUsageBytes    *int64 `json:"memory_usage_bytes,omitempty"`
}

type ClusterResourcesSummary struct {
	MetricsAvailable bool                `json:"metrics_available"`
	MetricsNote      string              `json:"metrics_note,omitempty"`
	Nodes            []NodeResourceUsage `json:"nodes"`
	Pods             []PodResourceUsage  `json:"pods"`
}

type nodeMetricsList struct {
	Items []struct {
		Metadata struct {
			Name string `json:"name"`
		} `json:"metadata"`
		Usage struct {
			CPU    string `json:"cpu"`
			Memory string `json:"memory"`
		} `json:"usage"`
	} `json:"items"`
}

type podMetricsList struct {
	Items []struct {
		Metadata struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		} `json:"metadata"`
		Containers []struct {
			Name  string `json:"name"`
			Usage struct {
				CPU    string `json:"cpu"`
				Memory string `json:"memory"`
			} `json:"usage"`
		} `json:"containers"`
	} `json:"items"`
}

type resourceUsageTotals struct {
	cpuMillis   int64
	memoryBytes int64
}

func GetClusterResources(ctx context.Context, client kubeclient.Interface, namespace string) (ClusterResourcesSummary, error) {
	nodesList, err := client.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		return ClusterResourcesSummary{}, err
	}

	// List all pods so node-level scheduled requests/limits remain accurate
	// even when the caller filters the returned pod list to a namespace.
	allPodsList, err := client.CoreV1().Pods(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
	if err != nil {
		return ClusterResourcesSummary{}, err
	}

	nodeMetrics, podMetrics, metricsErr := fetchMetricsFromServer(ctx, client, namespace)

	nodeReqLimits := make(map[string][4]int64, len(nodesList.Items))
	podUsages := make([]PodResourceUsage, 0, len(allPodsList.Items))

	for _, pod := range allPodsList.Items {
		cpuReq, cpuLim, memReq, memLim := sumPodRequestsAndLimits(pod)

		isActive := pod.Status.Phase != corev1.PodSucceeded && pod.Status.Phase != corev1.PodFailed
		if isActive && pod.Spec.NodeName != "" {
			agg := nodeReqLimits[pod.Spec.NodeName]
			agg[0] += cpuReq
			agg[1] += cpuLim
			agg[2] += memReq
			agg[3] += memLim
			nodeReqLimits[pod.Spec.NodeName] = agg
		}

		if namespace != "" && pod.Namespace != namespace {
			continue
		}

		entry := PodResourceUsage{
			Name:                pod.Name,
			Namespace:           pod.Namespace,
			NodeName:            pod.Spec.NodeName,
			CPURequestsMillis:   cpuReq,
			CPULimitsMillis:     cpuLim,
			MemoryRequestsBytes: memReq,
			MemoryLimitsBytes:   memLim,
		}

		if usage, ok := podMetrics[pod.Namespace+"/"+pod.Name]; ok {
			cpuVal := usage.cpuMillis
			memVal := usage.memoryBytes
			entry.CPUUsageMillis = &cpuVal
			entry.MemoryUsageBytes = &memVal
		}

		podUsages = append(podUsages, entry)
	}

	nodeUsages := make([]NodeResourceUsage, 0, len(nodesList.Items))
	for _, node := range nodesList.Items {
		agg := nodeReqLimits[node.Name]
		entry := NodeResourceUsage{
			Name:                   node.Name,
			CPUCapacityMillis:      quantityMillis(node.Status.Capacity, corev1.ResourceCPU),
			CPUAllocatableMillis:   quantityMillis(node.Status.Allocatable, corev1.ResourceCPU),
			CPURequestsMillis:      agg[0],
			CPULimitsMillis:        agg[1],
			MemoryCapacityBytes:    quantityBytes(node.Status.Capacity, corev1.ResourceMemory),
			MemoryAllocatableBytes: quantityBytes(node.Status.Allocatable, corev1.ResourceMemory),
			MemoryRequestsBytes:    agg[2],
			MemoryLimitsBytes:      agg[3],
		}

		if usage, ok := nodeMetrics[node.Name]; ok {
			cpuVal := usage.cpuMillis
			memVal := usage.memoryBytes
			entry.CPUUsageMillis = &cpuVal
			entry.MemoryUsageBytes = &memVal
		}

		nodeUsages = append(nodeUsages, entry)
	}

	sort.Slice(podUsages, func(i, j int) bool {
		aUsage := int64(0)
		bUsage := int64(0)
		if podUsages[i].MemoryUsageBytes != nil {
			aUsage = *podUsages[i].MemoryUsageBytes
		} else {
			aUsage = podUsages[i].MemoryRequestsBytes
		}
		if podUsages[j].MemoryUsageBytes != nil {
			bUsage = *podUsages[j].MemoryUsageBytes
		} else {
			bUsage = podUsages[j].MemoryRequestsBytes
		}
		if aUsage != bUsage {
			return aUsage > bUsage
		}
		return podUsages[i].Name < podUsages[j].Name
	})

	metricsAvailable := metricsErr == nil && (len(nodeMetrics) > 0 || len(podMetrics) > 0)
	note := "Live metrics-server CPU and memory usage retrieved."
	if !metricsAvailable {
		note = "metrics-server is unavailable; displaying Kubernetes allocatable capacity and pod requests/limits."
	}

	return ClusterResourcesSummary{
		MetricsAvailable: metricsAvailable,
		MetricsNote:      note,
		Nodes:            nodeUsages,
		Pods:             podUsages,
	}, nil
}

func fetchMetricsFromServer(
	ctx context.Context,
	client kubeclient.Interface,
	namespace string,
) (map[string]resourceUsageTotals, map[string]resourceUsageTotals, error) {
	restClient := client.Discovery().RESTClient()
	if restClient == nil {
		return nil, nil, nil
	}

	nodeRaw, err := restClient.Get().AbsPath("/apis/metrics.k8s.io/v1beta1/nodes").DoRaw(ctx)
	if err != nil {
		return nil, nil, err
	}

	podPath := "/apis/metrics.k8s.io/v1beta1/pods"
	if namespace != "" {
		podPath = "/apis/metrics.k8s.io/v1beta1/namespaces/" + namespace + "/pods"
	}
	podRaw, err := restClient.Get().AbsPath(podPath).DoRaw(ctx)
	if err != nil {
		return nil, nil, err
	}

	var parsedNodes nodeMetricsList
	if err := json.Unmarshal(nodeRaw, &parsedNodes); err != nil {
		return nil, nil, err
	}

	var parsedPods podMetricsList
	if err := json.Unmarshal(podRaw, &parsedPods); err != nil {
		return nil, nil, err
	}

	nodeTotals := make(map[string]resourceUsageTotals, len(parsedNodes.Items))
	for _, item := range parsedNodes.Items {
		nodeTotals[item.Metadata.Name] = resourceUsageTotals{
			cpuMillis:   parseMillis(item.Usage.CPU),
			memoryBytes: parseBytes(item.Usage.Memory),
		}
	}

	podTotals := make(map[string]resourceUsageTotals, len(parsedPods.Items))
	for _, item := range parsedPods.Items {
		var totals resourceUsageTotals
		for _, c := range item.Containers {
			totals.cpuMillis += parseMillis(c.Usage.CPU)
			totals.memoryBytes += parseBytes(c.Usage.Memory)
		}
		podTotals[item.Metadata.Namespace+"/"+item.Metadata.Name] = totals
	}

	return nodeTotals, podTotals, nil
}

func sumPodRequestsAndLimits(pod corev1.Pod) (cpuReq, cpuLim, memReq, memLim int64) {
	for _, c := range pod.Spec.Containers {
		cpuReq += quantityMillis(c.Resources.Requests, corev1.ResourceCPU)
		cpuLim += quantityMillis(c.Resources.Limits, corev1.ResourceCPU)
		memReq += quantityBytes(c.Resources.Requests, corev1.ResourceMemory)
		memLim += quantityBytes(c.Resources.Limits, corev1.ResourceMemory)
	}
	return cpuReq, cpuLim, memReq, memLim
}

func quantityMillis(list corev1.ResourceList, key corev1.ResourceName) int64 {
	if q, ok := list[key]; ok {
		return q.MilliValue()
	}
	return 0
}

func quantityBytes(list corev1.ResourceList, key corev1.ResourceName) int64 {
	if q, ok := list[key]; ok {
		return q.Value()
	}
	return 0
}

func parseMillis(raw string) int64 {
	if raw == "" {
		return 0
	}
	q, err := resource.ParseQuantity(raw)
	if err != nil {
		return 0
	}
	return q.MilliValue()
}

func parseBytes(raw string) int64 {
	if raw == "" {
		return 0
	}
	q, err := resource.ParseQuantity(raw)
	if err != nil {
		return 0
	}
	return q.Value()
}
