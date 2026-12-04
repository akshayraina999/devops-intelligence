package kubernetes

import (
	"context"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestListPodsIgnoresSuccessfulInitContainers(t *testing.T) {
	client := fake.NewClientset(&corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "web-1",
			Namespace: "default",
		},
		Spec: corev1.PodSpec{
			NodeName: "minikube",
			InitContainers: []corev1.Container{
				{Name: "init-db", Image: "busybox:1.36"},
			},
			Containers: []corev1.Container{
				{Name: "web", Image: "nginx:1.27"},
			},
		},
		Status: corev1.PodStatus{
			Phase: corev1.PodRunning,
			InitContainerStatuses: []corev1.ContainerStatus{
				{
					Name:         "init-db",
					RestartCount: 0,
					State: corev1.ContainerState{
						Terminated: &corev1.ContainerStateTerminated{
							ExitCode: 0,
							Reason:   "Completed",
						},
					},
				},
			},
			ContainerStatuses: []corev1.ContainerStatus{
				{
					Name:         "web",
					Ready:        true,
					RestartCount: 1,
					State: corev1.ContainerState{
						Running: &corev1.ContainerStateRunning{},
					},
				},
			},
		},
	})

	pods, err := ListPods(context.Background(), client, "default")
	if err != nil {
		t.Fatalf("ListPods returned unexpected error: %v", err)
	}

	if len(pods) != 1 {
		t.Fatalf("expected 1 pod, got %d", len(pods))
	}

	if len(pods[0].Issues) != 0 {
		t.Fatalf("expected no issues for completed init container, got %v", pods[0].Issues)
	}

	if pods[0].ReadyContainers != 1 || pods[0].TotalContainers != 1 {
		t.Fatalf("expected 1/1 ready containers, got %d/%d", pods[0].ReadyContainers, pods[0].TotalContainers)
	}
}

func TestGetPodDetailIncludesContainersAndScopedEvents(t *testing.T) {
	now := metav1.NewTime(time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC))

	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:              "api-crash",
			Namespace:         "payments",
			CreationTimestamp: now,
			Labels:            map[string]string{"app": "payments-api"},
		},
		Spec: corev1.PodSpec{
			NodeName:           "minikube",
			ServiceAccountName: "payments-sa",
			Containers: []corev1.Container{
				{
					Name:  "api",
					Image: "payments:v2",
					Resources: corev1.ResourceRequirements{
						Requests: corev1.ResourceList{
							corev1.ResourceCPU:    resource.MustParse("100m"),
							corev1.ResourceMemory: resource.MustParse("128Mi"),
						},
						Limits: corev1.ResourceList{
							corev1.ResourceCPU:    resource.MustParse("500m"),
							corev1.ResourceMemory: resource.MustParse("512Mi"),
						},
					},
				},
			},
		},
		Status: corev1.PodStatus{
			Phase:    corev1.PodRunning,
			PodIP:    "10.244.0.12",
			HostIP:   "192.168.49.2",
			QOSClass: corev1.PodQOSBurstable,
			Conditions: []corev1.PodCondition{
				{
					Type:               corev1.ContainersReady,
					Status:             corev1.ConditionFalse,
					Reason:             "ContainersNotReady",
					LastTransitionTime: now,
				},
			},
			ContainerStatuses: []corev1.ContainerStatus{
				{
					Name:         "api",
					Ready:        false,
					RestartCount: 4,
					State: corev1.ContainerState{
						Waiting: &corev1.ContainerStateWaiting{
							Reason:  "CrashLoopBackOff",
							Message: "back-off 40s restarting failed container",
						},
					},
					LastTerminationState: corev1.ContainerState{
						Terminated: &corev1.ContainerStateTerminated{
							ExitCode:   137,
							Reason:     "OOMKilled",
							FinishedAt: now,
						},
					},
				},
			},
		},
	}

	podEvent := &corev1.Event{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "api-crash.1",
			Namespace: "payments",
		},
		InvolvedObject: corev1.ObjectReference{
			Kind:      "Pod",
			Name:      "api-crash",
			Namespace: "payments",
		},
		Type:          "Warning",
		Reason:        "BackOff",
		Message:       "Back-off restarting failed container",
		Count:         4,
		LastTimestamp: now,
	}

	otherEvent := &corev1.Event{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "other-pod.1",
			Namespace: "payments",
		},
		InvolvedObject: corev1.ObjectReference{
			Kind:      "Pod",
			Name:      "unrelated-pod",
			Namespace: "payments",
		},
		Type:   "Normal",
		Reason: "Started",
	}

	client := fake.NewClientset(pod, podEvent, otherEvent)

	detail, err := GetPodDetail(context.Background(), client, "payments", "api-crash")
	if err != nil {
		t.Fatalf("GetPodDetail failed: %v", err)
	}

	if detail.Name != "api-crash" || detail.Namespace != "payments" {
		t.Fatalf("unexpected pod identity: %+v", detail)
	}

	if len(detail.Containers) != 1 {
		t.Fatalf("expected 1 container, got %d", len(detail.Containers))
	}

	c := detail.Containers[0]
	if c.State != "waiting" || c.StateReason != "CrashLoopBackOff" {
		t.Fatalf("unexpected container state: %+v", c)
	}
	if c.LastTerminationReason != "OOMKilled" || c.LastTerminationExitCode == nil || *c.LastTerminationExitCode != 137 {
		t.Fatalf("expected last termination OOMKilled/137, got %+v", c)
	}
	if c.CPURequest != "100m" || c.MemoryLimit != "512Mi" {
		t.Fatalf("unexpected resources: %+v", c)
	}

	if len(detail.Events) != 1 || detail.Events[0].ObjectName != "api-crash" {
		t.Fatalf("expected 1 pod-scoped event, got %+v", detail.Events)
	}
}

func TestGetPodLogsValidatesContainerAndTailLines(t *testing.T) {
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "worker-1",
			Namespace: "default",
		},
		Spec: corev1.PodSpec{
			Containers: []corev1.Container{
				{Name: "worker", Image: "busybox"},
			},
		},
	}

	client := fake.NewClientset(pod)

	res, err := GetPodLogs(context.Background(), client, "default", "worker-1", PodLogOptions{
		TailLines: 5000,
	})
	if err != nil {
		t.Fatalf("GetPodLogs failed: %v", err)
	}

	if res.Container != "worker" {
		t.Fatalf("expected default container 'worker', got %q", res.Container)
	}
	if res.TailLines != maxLogTailLines {
		t.Fatalf("expected tail lines clamped to %d, got %d", maxLogTailLines, res.TailLines)
	}

	_, err = GetPodLogs(context.Background(), client, "default", "worker-1", PodLogOptions{
		Container: "missing",
	})
	if !apierrors.IsBadRequest(err) {
		t.Fatalf("expected BadRequest for unknown container, got %v", err)
	}

	_, err = GetPodLogs(context.Background(), client, "default", "does-not-exist", PodLogOptions{})
	if !apierrors.IsNotFound(err) {
		t.Fatalf("expected NotFound for missing pod, got %v", err)
	}
}
