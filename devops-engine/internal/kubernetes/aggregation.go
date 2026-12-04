package kubernetes

import (
	"context"
	"sync"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

type ClusterStatusesResponse struct {
	CurrentContext string          `json:"current_context"`
	Clusters       []ClusterStatus `json:"clusters"`
}

type ClusterStatus struct {
	Context           string `json:"context"`
	Cluster           string `json:"cluster"`
	Namespace         string `json:"namespace"`
	Server            string `json:"server"`
	Current           bool   `json:"current"`
	Connected         bool   `json:"connected"`
	Status            string `json:"status"`
	KubernetesVersion string `json:"kubernetes_version,omitempty"`
	Platform          string `json:"platform,omitempty"`

	NodeCount      int `json:"node_count"`
	ReadyNodes     int `json:"ready_nodes"`
	NamespaceCount int `json:"namespace_count"`

	PodCount      int `json:"pod_count"`
	RunningPods   int `json:"running_pods"`
	PendingPods   int `json:"pending_pods"`
	FailedPods    int `json:"failed_pods"`
	UnhealthyPods int `json:"unhealthy_pods"`
	RestartCount  int `json:"restart_count"`

	Error string `json:"error,omitempty"`
}

// GetClusterStatuses discovers all configured Kubernetes contexts and
// collects a read-only health summary for each one.
func GetClusterStatuses(ctx context.Context) (ClusterStatusesResponse, error) {
	discovery, err := DiscoverContexts()
	if err != nil {
		return ClusterStatusesResponse{}, err
	}

	response := ClusterStatusesResponse{
		CurrentContext: discovery.CurrentContext,
		Clusters:       make([]ClusterStatus, len(discovery.Contexts)),
	}

	if len(discovery.Contexts) == 0 {
		return response, nil
	}

	// Limit concurrent cluster inspections to avoid overwhelming
	// the local machine or Kubernetes API servers.
	workerCount := 4
	if len(discovery.Contexts) < workerCount {
		workerCount = len(discovery.Contexts)
	}

	jobs := make(chan int)
	var workers sync.WaitGroup

	for i := 0; i < workerCount; i++ {
		workers.Add(1)

		go func() {
			defer workers.Done()

			for index := range jobs {
				response.Clusters[index] = inspectCluster(
					ctx,
					discovery.Contexts[index],
				)
			}
		}()
	}

	for index := range discovery.Contexts {
		jobs <- index
	}
	close(jobs)

	workers.Wait()

	return response, nil
}

func inspectCluster(ctx context.Context, info ContextInfo) ClusterStatus {
	result := ClusterStatus{
		Context:   info.Name,
		Cluster:   info.Cluster,
		Namespace: info.Namespace,
		Server:    info.Server,
		Current:   info.Current,
		Status:    "unreachable",
	}

	if err := ctx.Err(); err != nil {
		result.Error = "Cluster inspection was cancelled or timed out"
		return result
	}

	clientset, err := NewClientForContext(info.Name)
	if err != nil {
		result.Error = "Unable to create Kubernetes client"
		return result
	}

	clusterCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	serverVersion, err := clientset.Discovery().ServerVersion()
	if err != nil {
		result.Error = "Unable to connect to Kubernetes API server"
		return result
	}

	result.Connected = true
	result.Status = "healthy"
	result.KubernetesVersion = serverVersion.GitVersion
	result.Platform = serverVersion.Platform

	inspectionFailed := false

	nodes, err := ListNodes(clusterCtx, clientset)
	if err != nil {
		inspectionFailed = true
	} else {
		result.NodeCount = len(nodes)

		for _, node := range nodes {
			if node.Status == "Ready" {
				result.ReadyNodes++
			} else {
				result.Status = "degraded"
			}
		}
	}

	namespaces, err := ListNamespaces(clusterCtx, clientset)
	if err != nil {
		inspectionFailed = true
	} else {
		result.NamespaceCount = len(namespaces)
	}

	pods, err := ListPods(clusterCtx, clientset, metav1.NamespaceAll)
	if err != nil {
		inspectionFailed = true
	} else {
		result.PodCount = len(pods)

		for _, pod := range pods {
			result.RestartCount += int(pod.Restarts)

			switch pod.Phase {
			case "Running":
				result.RunningPods++
			case "Pending":
				result.PendingPods++
				result.UnhealthyPods++
			case "Failed":
				result.FailedPods++
				result.UnhealthyPods++
			case "Succeeded":
				// Completed pods are not considered unhealthy.
			default:
				result.UnhealthyPods++
			}

			if pod.Phase == "Running" &&
				pod.ReadyContainers < pod.TotalContainers {
				result.UnhealthyPods++
			}
		}

		if result.UnhealthyPods > 0 {
			result.Status = "degraded"
		}
	}

	if inspectionFailed {
		result.Status = "degraded"
		result.Error = "Unable to collect one or more cluster resource summaries"
	}

	return result
}
