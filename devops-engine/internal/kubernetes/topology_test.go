package kubernetes

import (
	"context"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestGetServiceTopologyBuildsDependencyGraphWithoutLeakingSecrets(t *testing.T) {
	pathType := networkingv1.PathTypePrefix
	replicas := int32(2)

	clientset := fake.NewSimpleClientset(
		&networkingv1.Ingress{
			ObjectMeta: metav1.ObjectMeta{Name: "api-ingress", Namespace: "prod"},
			Spec: networkingv1.IngressSpec{
				Rules: []networkingv1.IngressRule{
					{
						Host: "api.example.com",
						IngressRuleValue: networkingv1.IngressRuleValue{
							HTTP: &networkingv1.HTTPIngressRuleValue{
								Paths: []networkingv1.HTTPIngressPath{
									{
										Path:     "/",
										PathType: &pathType,
										Backend: networkingv1.IngressBackend{
											Service: &networkingv1.IngressServiceBackend{Name: "gateway"},
										},
									},
								},
							},
						},
					},
				},
			},
		},
		&corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Name: "gateway", Namespace: "prod"},
			Spec: corev1.ServiceSpec{
				Selector: map[string]string{"app": "gateway"},
				Type:     corev1.ServiceTypeClusterIP,
			},
		},
		&corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Name: "payments", Namespace: "prod"},
			Spec: corev1.ServiceSpec{
				Selector: map[string]string{"app": "payments"},
				Type:     corev1.ServiceTypeClusterIP,
			},
		},
		&appsv1.Deployment{
			ObjectMeta: metav1.ObjectMeta{Name: "gateway", Namespace: "prod"},
			Spec: appsv1.DeploymentSpec{
				Replicas: &replicas,
				Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "gateway"}},
				Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "gateway"}},
					Spec: corev1.PodSpec{
						Containers: []corev1.Container{
							{
								Name:  "gateway",
								Image: "acme/gateway:v2",
								Env: []corev1.EnvVar{
									{Name: "PAYMENTS_URL", Value: "http://payments.prod.svc.cluster.local:8080"},
									{
										Name: "API_SECRET",
										ValueFrom: &corev1.EnvVarSource{
											SecretKeyRef: &corev1.SecretKeySelector{
												LocalObjectReference: corev1.LocalObjectReference{Name: "gateway-secrets"},
												Key:                  "api_key",
											},
										},
									},
								},
							},
						},
					},
				},
			},
		},
		&appsv1.Deployment{
			ObjectMeta: metav1.ObjectMeta{Name: "payments", Namespace: "prod"},
			Spec: appsv1.DeploymentSpec{
				Replicas: &replicas,
				Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "payments"}},
				Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "payments"}},
					Spec: corev1.PodSpec{
						Containers: []corev1.Container{
							{Name: "payments", Image: "acme/payments:v1"},
						},
					},
				},
			},
		},
	)

	topo, err := GetServiceTopology(context.Background(), clientset, "prod")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(topo.Nodes) < 5 {
		t.Fatalf("expected Ingress, 2 Services, 2 Deployments, and Secret ref, got %+v", topo.Nodes)
	}

	hasRelation := func(src, rel, dst string) bool {
		for _, e := range topo.Edges {
			if e.Source == src && e.Relation == rel && e.Target == dst {
				return true
			}
		}
		return false
	}

	if !hasRelation("Ingress:prod/api-ingress", "exposes", "Service:prod/gateway") {
		t.Fatalf("missing ingress->gateway edge: %+v", topo.Edges)
	}
	if !hasRelation("Service:prod/gateway", "routes_to", "Deployment:prod/gateway") {
		t.Fatalf("missing service->deployment edge: %+v", topo.Edges)
	}
	if !hasRelation("Deployment:prod/gateway", "calls", "Service:prod/payments") {
		t.Fatalf("missing gateway->payments call edge: %+v", topo.Edges)
	}
	if !hasRelation("Deployment:prod/gateway", "reads_secret", "Secret:prod/gateway-secrets") {
		t.Fatalf("missing secret reference edge: %+v", topo.Edges)
	}
}
