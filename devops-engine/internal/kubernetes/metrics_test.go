package kubernetes

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestGetClusterResourcesComputesCapacityRequestsAndFallback(t *testing.T) {
	node := &corev1.Node{
		ObjectMeta: metav1.ObjectMeta{Name: "minikube"},
		Status: corev1.NodeStatus{
			Capacity: corev1.ResourceList{
				corev1.ResourceCPU:    resource.MustParse("4"),
				corev1.ResourceMemory: resource.MustParse("8Gi"),
			},
			Allocatable: corev1.ResourceList{
				corev1.ResourceCPU:    resource.MustParse("3800m"),
				corev1.ResourceMemory: resource.MustParse("7Gi"),
			},
		},
	}

	runningPod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "api-1", Namespace: "payments"},
		Spec: corev1.PodSpec{
			NodeName: "minikube",
			Containers: []corev1.Container{
				{
					Name: "api",
					Resources: corev1.ResourceRequirements{
						Requests: corev1.ResourceList{
							corev1.ResourceCPU:    resource.MustParse("250m"),
							corev1.ResourceMemory: resource.MustParse("256Mi"),
						},
						Limits: corev1.ResourceList{
							corev1.ResourceCPU:    resource.MustParse("500m"),
							corev1.ResourceMemory: resource.MustParse("512Mi"),
						},
					},
				},
			},
		},
		Status: corev1.PodStatus{Phase: corev1.PodRunning},
	}

	completedPod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "job-1", Namespace: "default"},
		Spec: corev1.PodSpec{
			NodeName: "minikube",
			Containers: []corev1.Container{
				{
					Name: "job",
					Resources: corev1.ResourceRequirements{
						Requests: corev1.ResourceList{
							corev1.ResourceCPU:    resource.MustParse("1000m"),
							corev1.ResourceMemory: resource.MustParse("1Gi"),
						},
					},
				},
			},
		},
		Status: corev1.PodStatus{Phase: corev1.PodSucceeded},
	}

	client := fake.NewClientset(node, runningPod, completedPod)

	summary, err := GetClusterResources(context.Background(), client, "payments")
	if err != nil {
		t.Fatalf("GetClusterResources failed: %v", err)
	}

	if summary.MetricsAvailable {
		t.Fatalf("expected MetricsAvailable=false on fake clientset without metrics-server")
	}

	if len(summary.Nodes) != 1 {
		t.Fatalf("expected 1 node, got %d", len(summary.Nodes))
	}

	// Only active (Running) pods count toward scheduled node requests, ignoring Succeeded pods.
	if summary.Nodes[0].CPURequestsMillis != 250 {
		t.Fatalf("expected 250m CPU requests on node, got %d", summary.Nodes[0].CPURequestsMillis)
	}
	if summary.Nodes[0].CPUAllocatableMillis != 3800 {
		t.Fatalf("expected 3800m CPU allocatable, got %d", summary.Nodes[0].CPUAllocatableMillis)
	}

	// Namespace filter restricts returned pod list to 'payments'.
	if len(summary.Pods) != 1 || summary.Pods[0].Name != "api-1" {
		t.Fatalf("expected 1 pod 'api-1', got %+v", summary.Pods)
	}
}
