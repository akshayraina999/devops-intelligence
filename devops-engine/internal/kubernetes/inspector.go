package kubernetes

import (
	"context"
	"fmt"
	"io"
	"sort"
	"strings"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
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

type PodConditionInfo struct {
	Type               string `json:"type"`
	Status             string `json:"status"`
	Reason             string `json:"reason,omitempty"`
	Message            string `json:"message,omitempty"`
	LastTransitionTime string `json:"last_transition_time,omitempty"`
}

type ContainerDetail struct {
	Name                        string `json:"name"`
	Image                       string `json:"image"`
	Ready                       bool   `json:"ready"`
	RestartCount                int32  `json:"restart_count"`
	State                       string `json:"state"`
	StateReason                 string `json:"state_reason,omitempty"`
	StateMessage                string `json:"state_message,omitempty"`
	StartedAt                   string `json:"started_at,omitempty"`
	ExitCode                    *int32 `json:"exit_code,omitempty"`
	LastTerminationReason       string `json:"last_termination_reason,omitempty"`
	LastTerminationMessage      string `json:"last_termination_message,omitempty"`
	LastTerminationExitCode     *int32 `json:"last_termination_exit_code,omitempty"`
	LastTerminationFinishedAt   string `json:"last_termination_finished_at,omitempty"`
	CPURequest                  string `json:"cpu_request,omitempty"`
	CPULimit                    string `json:"cpu_limit,omitempty"`
	MemoryRequest               string `json:"memory_request,omitempty"`
	MemoryLimit                 string `json:"memory_limit,omitempty"`
}

type PodDetail struct {
	Name            string             `json:"name"`
	Namespace       string             `json:"namespace"`
	Phase           string             `json:"phase"`
	Reason          string             `json:"reason,omitempty"`
	Message         string             `json:"message,omitempty"`
	NodeName        string             `json:"node_name,omitempty"`
	PodIP           string             `json:"pod_ip,omitempty"`
	HostIP          string             `json:"host_ip,omitempty"`
	QoSClass        string             `json:"qos_class,omitempty"`
	ServiceAccount  string             `json:"service_account,omitempty"`
	CreatedAt       string             `json:"created_at,omitempty"`
	Labels          map[string]string  `json:"labels,omitempty"`
	ReadyContainers int                `json:"ready_containers"`
	TotalContainers int                `json:"total_containers"`
	Restarts        int32              `json:"restarts"`
	Issues          []string           `json:"issues,omitempty"`
	Conditions      []PodConditionInfo `json:"conditions,omitempty"`
	Containers      []ContainerDetail  `json:"containers"`
	InitContainers  []ContainerDetail  `json:"init_containers,omitempty"`
	Events          []EventInfo        `json:"events,omitempty"`
}

type PodLogOptions struct {
	Container  string
	TailLines  int64
	Previous   bool
	Timestamps bool
}

type PodLogsResult struct {
	Namespace string `json:"namespace"`
	Pod       string `json:"pod"`
	Container string `json:"container"`
	Previous  bool   `json:"previous"`
	TailLines int64  `json:"tail_lines"`
	Logs      string `json:"logs"`
	LineCount int    `json:"line_count"`
}

func ListNodes(ctx context.Context, client kubeclient.Interface) ([]NodeInfo, error) {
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

func ListNamespaces(ctx context.Context, client kubeclient.Interface) ([]NamespaceInfo, error) {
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

func ListPods(ctx context.Context, client kubeclient.Interface, namespace string) ([]PodInfo, error) {
	pods, err := client.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]PodInfo, 0, len(pods.Items))

	for _, pod := range pods.Items {
		info := summarizePod(pod)
		result = append(result, info)
	}

	return result, nil
}

func summarizePod(pod corev1.Pod) PodInfo {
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

	// Inspect regular application containers.
	for _, status := range pod.Status.ContainerStatuses {
		if status.Ready {
			info.ReadyContainers++
		}

		info.Restarts += status.RestartCount

		if issue, ok := extractContainerIssue(status); ok {
			info.Issues = append(info.Issues, issue)
		}
	}

	// Inspect init containers separately. Successful init containers
	// commonly terminate with exit code 0 and are not issues.
	for _, status := range pod.Status.InitContainerStatuses {
		info.Restarts += status.RestartCount

		if issue, ok := extractContainerIssue(status); ok {
			info.Issues = append(info.Issues, issue)
		}
	}

	// Surface scheduling and readiness condition failures when pod status
	// hasn't already recorded a more specific container issue.
	if pod.Status.Phase != corev1.PodSucceeded {
		for _, cond := range pod.Status.Conditions {
			if cond.Status != corev1.ConditionFalse {
				continue
			}

			if cond.Type == corev1.PodScheduled {
				if info.Reason == "" {
					info.Reason = cond.Message
					if info.Reason == "" {
						info.Reason = cond.Reason
					}
				}
				if cond.Reason != "" {
					info.Issues = append(info.Issues, cond.Reason)
				}
			} else if cond.Type == corev1.PodReady &&
				cond.Reason != "" &&
				cond.Reason != "PodCompleted" &&
				len(info.Issues) == 0 &&
				info.ReadyContainers < info.TotalContainers {
				if info.Reason == "" {
					info.Reason = cond.Message
					if info.Reason == "" {
						info.Reason = cond.Reason
					}
				}
				info.Issues = append(info.Issues, cond.Reason)
			}
		}
	}

	return info
}

func extractContainerIssue(status corev1.ContainerStatus) (string, bool) {
	if status.State.Waiting != nil {
		reason := status.State.Waiting.Reason
		if reason == "" {
			reason = "Waiting"
		}
		return status.Name + ": " + reason, true
	}

	// Only non-zero exit codes indicate a failed termination.
	if status.State.Terminated != nil && status.State.Terminated.ExitCode != 0 {
		reason := status.State.Terminated.Reason
		if reason == "" {
			reason = fmt.Sprintf("ExitCode: %d", status.State.Terminated.ExitCode)
		}
		return status.Name + ": " + reason, true
	}

	return "", false
}

func ListEvents(ctx context.Context, client kubeclient.Interface, namespace string) ([]EventInfo, error) {
	events, err := client.CoreV1().Events(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	return convertEvents(events.Items), nil
}

func GetPodDetail(ctx context.Context, client kubeclient.Interface, namespace, podName string) (PodDetail, error) {
	if namespace == "" {
		return PodDetail{}, apierrors.NewBadRequest("namespace is required")
	}
	if podName == "" {
		return PodDetail{}, apierrors.NewBadRequest("pod name is required")
	}

	pod, err := client.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{})
	if err != nil {
		return PodDetail{}, err
	}

	summary := summarizePod(*pod)

	conditions := make([]PodConditionInfo, 0, len(pod.Status.Conditions))
	for _, cond := range pod.Status.Conditions {
		conditions = append(conditions, PodConditionInfo{
			Type:               string(cond.Type),
			Status:             string(cond.Status),
			Reason:             cond.Reason,
			Message:            cond.Message,
			LastTransitionTime: formatTime(cond.LastTransitionTime.Time),
		})
	}

	detail := PodDetail{
		Name:            pod.Name,
		Namespace:       pod.Namespace,
		Phase:           summary.Phase,
		Reason:          pod.Status.Reason,
		Message:         pod.Status.Message,
		NodeName:        pod.Spec.NodeName,
		PodIP:           pod.Status.PodIP,
		HostIP:          pod.Status.HostIP,
		QoSClass:        string(pod.Status.QOSClass),
		ServiceAccount:  pod.Spec.ServiceAccountName,
		CreatedAt:       formatTime(pod.CreationTimestamp.Time),
		Labels:          pod.Labels,
		ReadyContainers: summary.ReadyContainers,
		TotalContainers: summary.TotalContainers,
		Restarts:        summary.Restarts,
		Issues:          summary.Issues,
		Conditions:      conditions,
		Containers:      buildContainerDetails(pod.Spec.Containers, pod.Status.ContainerStatuses),
		InitContainers:  buildContainerDetails(pod.Spec.InitContainers, pod.Status.InitContainerStatuses),
	}

	eventSelector := fields.AndSelectors(
		fields.OneTermEqualSelector("involvedObject.kind", "Pod"),
		fields.OneTermEqualSelector("involvedObject.name", podName),
	).String()

	eventsList, err := client.CoreV1().Events(namespace).List(ctx, metav1.ListOptions{
		FieldSelector: eventSelector,
	})
	if err == nil {
		// Defensive filter in case a fake client or proxy ignores FieldSelector.
		podEvents := make([]corev1.Event, 0, len(eventsList.Items))
		for _, event := range eventsList.Items {
			if event.InvolvedObject.Kind == "Pod" && event.InvolvedObject.Name == podName {
				podEvents = append(podEvents, event)
			}
		}
		detail.Events = convertEvents(podEvents)
	}

	return detail, nil
}

func buildContainerDetails(specs []corev1.Container, statuses []corev1.ContainerStatus) []ContainerDetail {
	statusByName := make(map[string]corev1.ContainerStatus, len(statuses))
	for _, status := range statuses {
		statusByName[status.Name] = status
	}

	details := make([]ContainerDetail, 0, len(specs))
	for _, spec := range specs {
		item := ContainerDetail{
			Name:  spec.Name,
			Image: spec.Image,
			State: "unknown",
		}

		if cpuReq, ok := spec.Resources.Requests[corev1.ResourceCPU]; ok {
			item.CPURequest = cpuReq.String()
		}
		if memReq, ok := spec.Resources.Requests[corev1.ResourceMemory]; ok {
			item.MemoryRequest = memReq.String()
		}
		if cpuLim, ok := spec.Resources.Limits[corev1.ResourceCPU]; ok {
			item.CPULimit = cpuLim.String()
		}
		if memLim, ok := spec.Resources.Limits[corev1.ResourceMemory]; ok {
			item.MemoryLimit = memLim.String()
		}

		if status, exists := statusByName[spec.Name]; exists {
			item.Ready = status.Ready
			item.RestartCount = status.RestartCount
			if status.Image != "" {
				item.Image = status.Image
			}

			switch {
			case status.State.Running != nil:
				item.State = "running"
				item.StartedAt = formatTime(status.State.Running.StartedAt.Time)
			case status.State.Waiting != nil:
				item.State = "waiting"
				item.StateReason = status.State.Waiting.Reason
				item.StateMessage = status.State.Waiting.Message
			case status.State.Terminated != nil:
				item.State = "terminated"
				item.StateReason = status.State.Terminated.Reason
				item.StateMessage = status.State.Terminated.Message
				item.StartedAt = formatTime(status.State.Terminated.StartedAt.Time)
				exitCode := status.State.Terminated.ExitCode
				item.ExitCode = &exitCode
			}

			if status.LastTerminationState.Terminated != nil {
				term := status.LastTerminationState.Terminated
				item.LastTerminationReason = term.Reason
				item.LastTerminationMessage = term.Message
				item.LastTerminationFinishedAt = formatTime(term.FinishedAt.Time)
				exitCode := term.ExitCode
				item.LastTerminationExitCode = &exitCode
			}
		}

		details = append(details, item)
	}

	return details
}

func convertEvents(items []corev1.Event) []EventInfo {
	result := make([]EventInfo, 0, len(items))

	for _, event := range items {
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

	return result
}

const (
	defaultLogTailLines int64 = 200
	maxLogTailLines     int64 = 2000
	maxLogBytes         int64 = 1024 * 1024 // 1 MiB safety limit
)

func GetPodLogs(ctx context.Context, client kubeclient.Interface, namespace, podName string, opts PodLogOptions) (PodLogsResult, error) {
	if namespace == "" {
		return PodLogsResult{}, apierrors.NewBadRequest("namespace is required")
	}
	if podName == "" {
		return PodLogsResult{}, apierrors.NewBadRequest("pod name is required")
	}

	pod, err := client.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{})
	if err != nil {
		return PodLogsResult{}, err
	}

	container := opts.Container
	if container == "" {
		if len(pod.Spec.Containers) == 0 {
			return PodLogsResult{}, apierrors.NewBadRequest(fmt.Sprintf("pod %q has no containers", podName))
		}
		container = pod.Spec.Containers[0].Name
	} else if !podHasContainer(pod, container) {
		return PodLogsResult{}, apierrors.NewBadRequest(fmt.Sprintf("container %q not found in pod %q", container, podName))
	}

	tailLines := opts.TailLines
	if tailLines <= 0 {
		tailLines = defaultLogTailLines
	} else if tailLines > maxLogTailLines {
		tailLines = maxLogTailLines
	}

	logOptions := &corev1.PodLogOptions{
		Container:  container,
		TailLines:  &tailLines,
		Previous:   opts.Previous,
		Timestamps: opts.Timestamps,
	}

	stream, err := client.CoreV1().Pods(namespace).GetLogs(podName, logOptions).Stream(ctx)
	if err != nil {
		return PodLogsResult{}, err
	}
	defer stream.Close()

	rawBytes, err := io.ReadAll(io.LimitReader(stream, maxLogBytes))
	if err != nil {
		return PodLogsResult{}, fmt.Errorf("read pod logs: %w", err)
	}

	logsText := strings.TrimRight(string(rawBytes), "\n")
	lineCount := 0
	if logsText != "" {
		lineCount = strings.Count(logsText, "\n") + 1
	}

	return PodLogsResult{
		Namespace: namespace,
		Pod:       podName,
		Container: container,
		Previous:  opts.Previous,
		TailLines: tailLines,
		Logs:      logsText,
		LineCount: lineCount,
	}, nil
}

func podHasContainer(pod *corev1.Pod, container string) bool {
	for _, c := range pod.Spec.Containers {
		if c.Name == container {
			return true
		}
	}
	for _, c := range pod.Spec.InitContainers {
		if c.Name == container {
			return true
		}
	}
	return false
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
