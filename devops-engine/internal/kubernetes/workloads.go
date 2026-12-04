package kubernetes

import (
	"context"
	"fmt"
	"sort"
	"sync"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	kubeclient "k8s.io/client-go/kubernetes"
)

type WorkloadInfo struct {
	Kind              string            `json:"kind"`
	Name              string            `json:"name"`
	Namespace         string            `json:"namespace"`
	DesiredReplicas   int32             `json:"desired_replicas"`
	ReadyReplicas     int32             `json:"ready_replicas"`
	AvailableReplicas int32             `json:"available_replicas"`
	UpdatedReplicas   int32             `json:"updated_replicas"`
	Status            string            `json:"status"`
	Images            []string          `json:"images,omitempty"`
	Selector          map[string]string `json:"selector,omitempty"`
	Issues            []string          `json:"issues,omitempty"`
	CreatedAt         string            `json:"created_at,omitempty"`
}

func ListDeployments(ctx context.Context, client kubeclient.Interface, namespace string) ([]WorkloadInfo, error) {
	deployments, err := client.AppsV1().Deployments(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]WorkloadInfo, 0, len(deployments.Items))
	for _, dep := range deployments.Items {
		desired := int32(1)
		if dep.Spec.Replicas != nil {
			desired = *dep.Spec.Replicas
		}

		var issues []string
		for _, cond := range dep.Status.Conditions {
			if cond.Type == appsv1.DeploymentReplicaFailure && cond.Status == corev1.ConditionTrue {
				issues = append(issues, formatConditionIssue(string(cond.Type), cond.Reason, cond.Message))
			}
			if cond.Type == appsv1.DeploymentAvailable && cond.Status == corev1.ConditionFalse && desired > 0 {
				issues = append(issues, formatConditionIssue(string(cond.Type), cond.Reason, cond.Message))
			}
			if cond.Type == appsv1.DeploymentProgressing && cond.Status == corev1.ConditionFalse {
				issues = append(issues, formatConditionIssue(string(cond.Type), cond.Reason, cond.Message))
			}
		}

		issues = appendReplicaIssues(issues, desired, dep.Status.ReadyReplicas, dep.Status.AvailableReplicas, dep.Status.UpdatedReplicas)

		result = append(result, WorkloadInfo{
			Kind:              "Deployment",
			Name:              dep.Name,
			Namespace:         dep.Namespace,
			DesiredReplicas:   desired,
			ReadyReplicas:     dep.Status.ReadyReplicas,
			AvailableReplicas: dep.Status.AvailableReplicas,
			UpdatedReplicas:   dep.Status.UpdatedReplicas,
			Status:            workloadStatus(desired, issues),
			Images:            extractTemplateImages(dep.Spec.Template.Spec),
			Selector:          dep.Spec.Selector.MatchLabels,
			Issues:            issues,
			CreatedAt:         formatTime(dep.CreationTimestamp.Time),
		})
	}

	return result, nil
}

func ListReplicaSets(ctx context.Context, client kubeclient.Interface, namespace string) ([]WorkloadInfo, error) {
	replicaSets, err := client.AppsV1().ReplicaSets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]WorkloadInfo, 0, len(replicaSets.Items))
	for _, rs := range replicaSets.Items {
		desired := int32(1)
		if rs.Spec.Replicas != nil {
			desired = *rs.Spec.Replicas
		}

		var issues []string
		for _, cond := range rs.Status.Conditions {
			if cond.Type == appsv1.ReplicaSetReplicaFailure && cond.Status == corev1.ConditionTrue {
				issues = append(issues, formatConditionIssue(string(cond.Type), cond.Reason, cond.Message))
			}
		}

		issues = appendReplicaIssues(issues, desired, rs.Status.ReadyReplicas, rs.Status.AvailableReplicas, rs.Status.Replicas)

		var matchLabels map[string]string
		if rs.Spec.Selector != nil {
			matchLabels = rs.Spec.Selector.MatchLabels
		}

		result = append(result, WorkloadInfo{
			Kind:              "ReplicaSet",
			Name:              rs.Name,
			Namespace:         rs.Namespace,
			DesiredReplicas:   desired,
			ReadyReplicas:     rs.Status.ReadyReplicas,
			AvailableReplicas: rs.Status.AvailableReplicas,
			UpdatedReplicas:   rs.Status.Replicas,
			Status:            workloadStatus(desired, issues),
			Images:            extractTemplateImages(rs.Spec.Template.Spec),
			Selector:          matchLabels,
			Issues:            issues,
			CreatedAt:         formatTime(rs.CreationTimestamp.Time),
		})
	}

	return result, nil
}

func ListStatefulSets(ctx context.Context, client kubeclient.Interface, namespace string) ([]WorkloadInfo, error) {
	statefulSets, err := client.AppsV1().StatefulSets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	result := make([]WorkloadInfo, 0, len(statefulSets.Items))
	for _, sts := range statefulSets.Items {
		desired := int32(1)
		if sts.Spec.Replicas != nil {
			desired = *sts.Spec.Replicas
		}

		issues := appendReplicaIssues(nil, desired, sts.Status.ReadyReplicas, sts.Status.AvailableReplicas, sts.Status.UpdatedReplicas)

		var matchLabels map[string]string
		if sts.Spec.Selector != nil {
			matchLabels = sts.Spec.Selector.MatchLabels
		}

		result = append(result, WorkloadInfo{
			Kind:              "StatefulSet",
			Name:              sts.Name,
			Namespace:         sts.Namespace,
			DesiredReplicas:   desired,
			ReadyReplicas:     sts.Status.ReadyReplicas,
			AvailableReplicas: sts.Status.AvailableReplicas,
			UpdatedReplicas:   sts.Status.UpdatedReplicas,
			Status:            workloadStatus(desired, issues),
			Images:            extractTemplateImages(sts.Spec.Template.Spec),
			Selector:          matchLabels,
			Issues:            issues,
			CreatedAt:         formatTime(sts.CreationTimestamp.Time),
		})
	}

	return result, nil
}

// ListWorkloads aggregates Deployments, StatefulSets, and active/unhealthy ReplicaSets.
func ListWorkloads(ctx context.Context, client kubeclient.Interface, namespace string) ([]WorkloadInfo, error) {
	var (
		deployments  []WorkloadInfo
		replicaSets  []WorkloadInfo
		statefulSets []WorkloadInfo
		depErr       error
		rsErr        error
		stsErr       error
		wg           sync.WaitGroup
	)

	wg.Add(3)
	go func() {
		defer wg.Done()
		deployments, depErr = ListDeployments(ctx, client, namespace)
	}()
	go func() {
		defer wg.Done()
		replicaSets, rsErr = ListReplicaSets(ctx, client, namespace)
	}()
	go func() {
		defer wg.Done()
		statefulSets, stsErr = ListStatefulSets(ctx, client, namespace)
	}()
	wg.Wait()

	if depErr != nil {
		return nil, depErr
	}
	if rsErr != nil {
		return nil, rsErr
	}
	if stsErr != nil {
		return nil, stsErr
	}

	combined := make([]WorkloadInfo, 0, len(deployments)+len(statefulSets)+len(replicaSets))
	combined = append(combined, deployments...)
	combined = append(combined, statefulSets...)

	// Include ReplicaSets that have desired replicas > 0 or active issues
	// so historical 0-replica rollout revisions don't clutter the list.
	for _, rs := range replicaSets {
		if rs.DesiredReplicas > 0 || len(rs.Issues) > 0 {
			combined = append(combined, rs)
		}
	}

	sort.Slice(combined, func(i, j int) bool {
		if (combined[i].Status == "Degraded") != (combined[j].Status == "Degraded") {
			return combined[i].Status == "Degraded"
		}
		if combined[i].Namespace != combined[j].Namespace {
			return combined[i].Namespace < combined[j].Namespace
		}
		if combined[i].Kind != combined[j].Kind {
			return combined[i].Kind < combined[j].Kind
		}
		return combined[i].Name < combined[j].Name
	})

	return combined, nil
}

func appendReplicaIssues(issues []string, desired, ready, available, updated int32) []string {
	if desired <= 0 {
		return issues
	}

	if ready < desired {
		issues = append(issues, fmt.Sprintf("Ready replicas %d/%d", ready, desired))
	}
	if available < desired {
		issues = append(issues, fmt.Sprintf("Available replicas %d/%d", available, desired))
	}
	if updated < desired {
		issues = append(issues, fmt.Sprintf("Updated replicas %d/%d", updated, desired))
	}

	return issues
}

func workloadStatus(desired int32, issues []string) string {
	if len(issues) > 0 {
		return "Degraded"
	}
	if desired == 0 {
		return "ScaledToZero"
	}
	return "Healthy"
}

func formatConditionIssue(condType, reason, message string) string {
	if reason != "" && message != "" {
		return fmt.Sprintf("%s (%s): %s", condType, reason, message)
	}
	if reason != "" {
		return fmt.Sprintf("%s (%s)", condType, reason)
	}
	if message != "" {
		return fmt.Sprintf("%s: %s", condType, message)
	}
	return condType
}

func extractTemplateImages(spec corev1.PodSpec) []string {
	images := make([]string, 0, len(spec.Containers))
	for _, c := range spec.Containers {
		if c.Image != "" {
			images = append(images, c.Image)
		}
	}
	return images
}
