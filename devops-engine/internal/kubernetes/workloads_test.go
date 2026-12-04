package kubernetes

import (
	"context"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func int32Ptr(v int32) *int32 {
	return &v
}

func TestListWorkloadsAggregatesAndDetectsUnhealthyWorkloads(t *testing.T) {
	healthyDep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "default"},
		Spec: appsv1.DeploymentSpec{
			Replicas: int32Ptr(2),
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}},
			Template: corev1.PodTemplateSpec{
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{Name: "web", Image: "nginx:1.27"}},
				},
			},
		},
		Status: appsv1.DeploymentStatus{
			Replicas:          2,
			ReadyReplicas:     2,
			AvailableReplicas: 2,
			UpdatedReplicas:   2,
		},
	}

	degradedDep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: "payments-api", Namespace: "payments"},
		Spec: appsv1.DeploymentSpec{
			Replicas: int32Ptr(3),
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "payments-api"}},
			Template: corev1.PodTemplateSpec{
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{Name: "api", Image: "payments:v2"}},
				},
			},
		},
		Status: appsv1.DeploymentStatus{
			Replicas:          3,
			ReadyReplicas:     1,
			AvailableReplicas: 1,
			UpdatedReplicas:   2,
			Conditions: []appsv1.DeploymentCondition{
				{
					Type:    appsv1.DeploymentAvailable,
					Status:  corev1.ConditionFalse,
					Reason:  "MinimumReplicasUnavailable",
					Message: "Deployment does not have minimum availability.",
				},
			},
		},
	}

	scaledDownRS := &appsv1.ReplicaSet{
		ObjectMeta: metav1.ObjectMeta{Name: "web-old", Namespace: "default"},
		Spec: appsv1.ReplicaSetSpec{
			Replicas: int32Ptr(0),
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}},
		},
		Status: appsv1.ReplicaSetStatus{Replicas: 0},
	}

	degradedSTS := &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: "redis", Namespace: "cache"},
		Spec: appsv1.StatefulSetSpec{
			Replicas: int32Ptr(3),
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "redis"}},
		},
		Status: appsv1.StatefulSetStatus{
			Replicas:          3,
			ReadyReplicas:     2,
			AvailableReplicas: 2,
			UpdatedReplicas:   3,
		},
	}

	client := fake.NewClientset(healthyDep, degradedDep, scaledDownRS, degradedSTS)

	workloads, err := ListWorkloads(context.Background(), client, "")
	if err != nil {
		t.Fatalf("ListWorkloads failed: %v", err)
	}

	// Scaled-to-zero historical ReplicaSet with no issues should be excluded from aggregated workloads.
	if len(workloads) != 3 {
		t.Fatalf("expected 3 workloads, got %d: %+v", len(workloads), workloads)
	}

	// Degraded workloads should be sorted first.
	if workloads[0].Status != "Degraded" || workloads[1].Status != "Degraded" {
		t.Fatalf("expected degraded workloads first, got %+v", workloads)
	}
	if workloads[2].Status != "Healthy" || workloads[2].Name != "web" {
		t.Fatalf("expected healthy web deployment last, got %+v", workloads[2])
	}

	if len(workloads[0].Issues) == 0 || len(workloads[1].Issues) == 0 {
		t.Fatalf("expected issues on degraded workloads, got %+v", workloads)
	}
}

func TestListPodsSurfacesPendingSchedulingCondition(t *testing.T) {
	pendingPod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "unsched-pod", Namespace: "default"},
		Spec: corev1.PodSpec{
			Containers: []corev1.Container{{Name: "app", Image: "nginx"}},
		},
		Status: corev1.PodStatus{
			Phase: corev1.PodPending,
			Conditions: []corev1.PodCondition{
				{
					Type:    corev1.PodScheduled,
					Status:  corev1.ConditionFalse,
					Reason:  "Unschedulable",
					Message: "0/1 nodes are available: Insufficient memory.",
				},
			},
		},
	}

	client := fake.NewClientset(pendingPod)
	pods, err := ListPods(context.Background(), client, "default")
	if err != nil {
		t.Fatalf("ListPods failed: %v", err)
	}

	if len(pods) != 1 {
		t.Fatalf("expected 1 pod, got %d", len(pods))
	}
	if pods[0].Reason == "" || len(pods[0].Issues) == 0 || pods[0].Issues[0] != "Unschedulable" {
		t.Fatalf("expected Unschedulable issue and reason, got %+v", pods[0])
	}
}
