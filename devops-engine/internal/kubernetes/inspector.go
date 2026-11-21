package kubernetes

import (
	"context"
	"sort"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	kubeclient "k8s.io/client-go/kubernetes"
)

type NodeInfo struct {
	Name         string   `json:"name"`
	Status       string   `json:"status"`
	Roles        []string `json:"roles"`
	Version      string   `json:"version"`
	InternalIP   string   `json:"internal_ip"`
	OSImage      string   `json:"os_image"`
	Architecture string   `json:"architecture"`
}

type NamespaceInfo struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}

type PodInfo struct {
	Name            string   `json:"name"`
	Namespace       string   `json:"namespace"`
	Phase           string   `json:"phase"`
	ReadyContainers int      `json:"ready_containers"`
	TotalContainers int      `json:"total_containers"`
	Restarts        int32    `json:"restarts"`
	NodeName        string   `json:"node_name"`
	Reason          string   `json:"reason,omitempty"`
	Issues          []string `json:"issues,omitempty"`
}

type EventInfo struct {
	Namespace  string `json:"namespace"`
	Type       string `json:"type"`
	Reason     string `json:"reason"`
	Message    string `json:"message"`
	ObjectKind string `json:"object_kind"`
	ObjectName string `json:"object_name"`
	Count      int32  `json:"count"`
	FirstSeen  string `json:"first_seen,omitempty"`
	LastSeen   string `json:"last_seen,omitempty"`
}

func ListNodes(ctx context.Context, client *kubeclient.Clientset) ([]NodeInfo, error) {
	nodes, err := client.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]NodeInfo, 0, len(nodes.Items))

	for _, node := range nodes.Items {
		status := "Unknown"

		for _, condition := range node.Status.Conditions {
			if condition.Type == corev1.NodeReady {
				if condition.Status == corev1.ConditionTrue {
					status = "Ready"
				} else {
					status = "NotReady"
				}
				break
			}
		}

		roles := make([]string, 0)

		for label := range node.Labels {
			const prefix = "node-role.kubernetes.io/"
			if len(label) > len(prefix) && label[:len(prefix)] == prefix {
				roles = append(roles, label[len(prefix):])
			}
		}

		sort.Strings(roles)

		internalIP := ""
		for _, address := range node.Status.Addresses {
			if address.Type == corev1.NodeInternalIP {
				internalIP = address.Address
				break
			}
		}

		result = append(result, NodeInfo{
			Name:         node.Name,
			Status:       status,
			Roles:        roles,
			Version:      node.Status.NodeInfo.KubeletVersion,
			InternalIP:   internalIP,
			OSImage:      node.Status.NodeInfo.OSImage,
			Architecture: node.Status.NodeInfo.Architecture,
		})
	}

	return result, nil
}

func ListNamespaces(ctx context.Context, client *kubeclient.Clientset) ([]NamespaceInfo, error) {
	namespaces, err := client.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]NamespaceInfo, 0, len(namespaces.Items))

	for _, namespace := range namespaces.Items {
		result = append(result, NamespaceInfo{
			Name:   namespace.Name,
			Status: string(namespace.Status.Phase),
		})
	}

	return result, nil
}

func ListPods(ctx context.Context, client *kubeclient.Clientset, namespace string) ([]PodInfo, error) {
	pods, err := client.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]PodInfo, 0, len(pods.Items))

	for _, pod := range pods.Items {
		info := PodInfo{
			Name:            pod.Name,
			Namespace:       pod.Namespace,
			Phase:           string(pod.Status.Phase),
			TotalContainers: len(pod.Spec.Containers),
			NodeName:        pod.Spec.NodeName,
			Reason:          pod.Status.Reason,
		}

		if info.Reason == "" {
			info.Reason = pod.Status.Message
		}

		for _, status := range pod.Status.ContainerStatuses {
			if status.Ready {
				info.ReadyContainers++
			}

			info.Restarts += status.RestartCount

			if status.State.Waiting != nil {
				info.Issues = append(info.Issues,
					status.Name+": "+status.State.Waiting.Reason)
			}

			if status.State.Terminated != nil {
				info.Issues = append(info.Issues,
					status.Name+": "+status.State.Terminated.Reason)
			}
		}

		for _, status := range pod.Status.InitContainerStatuses {
			info.Restarts += status.RestartCount

			if status.State.Waiting != nil {
				info.Issues = append(info.Issues,
					status.Name+": "+status.State.Waiting.Reason)
			}

			if status.State.Terminated != nil {
				info.Issues = append(info.Issues,
					status.Name+": "+status.State.Terminated.Reason)
			}
		}

		result = append(result, info)
	}

	return result, nil
}

func ListEvents(ctx context.Context, client *kubeclient.Clientset, namespace string) ([]EventInfo, error) {
	events, err := client.CoreV1().Events(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]EventInfo, 0, len(events.Items))

	for _, event := range events.Items {
		lastSeen := event.EventTime.Time
		if lastSeen.IsZero() {
			lastSeen = event.LastTimestamp.Time
		}
		if lastSeen.IsZero() {
			lastSeen = event.CreationTimestamp.Time
		}

		firstSeen := event.FirstTimestamp.Time
		if firstSeen.IsZero() {
			firstSeen = event.CreationTimestamp.Time
		}

		result = append(result, EventInfo{
			Namespace:  event.Namespace,
			Type:       event.Type,
			Reason:     event.Reason,
			Message:    event.Message,
			ObjectKind: event.InvolvedObject.Kind,
			ObjectName: event.InvolvedObject.Name,
			Count:      event.Count,
			FirstSeen:  formatTime(firstSeen),
			LastSeen:   formatTime(lastSeen),
		})
	}

	sort.Slice(result, func(i, j int) bool {
		return result[i].LastSeen > result[j].LastSeen
	})

	return result, nil
}

func formatTime(value interface {
	IsZero() bool
	Format(string) string
}) string {
	if value.IsZero() {
		return ""
	}
	return value.Format("2006-01-02T15:04:05Z07:00")
}
