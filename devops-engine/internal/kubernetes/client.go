package kubernetes

import (
	"context"
	"errors"
	"fmt"
	"time"

	kubeclient "k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/clientcmd"
)

var (
	ErrContextRequired = errors.New("Kubernetes context is required")
	ErrContextNotFound = errors.New("Kubernetes context was not found in kubeconfig")
)

// NewClientForContext creates a Kubernetes client for an explicitly
// selected kubeconfig context. It does not change the current context.
func NewClientForContext(contextName string) (*kubeclient.Clientset, error) {
	if contextName == "" {
		return nil, ErrContextRequired
	}

	loadingRules := clientcmd.NewDefaultClientConfigLoadingRules()

	config, err := loadingRules.Load()
	if err != nil {
		return nil, fmt.Errorf("load kubeconfig: %w", err)
	}

	contextConfig, exists := config.Contexts[contextName]
	if !exists || contextConfig == nil {
		return nil, fmt.Errorf("%w: %q", ErrContextNotFound, contextName)
	}

	overrides := &clientcmd.ConfigOverrides{
		CurrentContext: contextName,
	}

	clientConfig := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
		loadingRules,
		overrides,
	)

	restConfig, err := clientConfig.ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("build Kubernetes client configuration: %w", err)
	}

	restConfig.Timeout = 10 * time.Second

	clientset, err := kubeclient.NewForConfig(restConfig)
	if err != nil {
		return nil, fmt.Errorf("create Kubernetes client: %w", err)
	}

	return clientset, nil
}

type ConnectionInfo struct {
	Context           string `json:"context"`
	Cluster           string `json:"cluster"`
	Connected         bool   `json:"connected"`
	KubernetesVersion string `json:"kubernetes_version"`
	Platform          string `json:"platform"`
}

// CheckConnection verifies connectivity by querying the API server.
func CheckConnection(contextName string) (ConnectionInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	return CheckConnectionWithContext(ctx, contextName)
}

// CheckConnectionWithContext verifies connectivity using the supplied context.
func CheckConnectionWithContext(ctx context.Context, contextName string) (ConnectionInfo, error) {
	clientset, err := NewClientForContext(contextName)
	if err != nil {
		return ConnectionInfo{}, err
	}

	if err := ctx.Err(); err != nil {
		return ConnectionInfo{}, err
	}

	serverVersion, err := clientset.Discovery().ServerVersion()
	if err != nil {
		return ConnectionInfo{}, fmt.Errorf("connect to Kubernetes API server: %w", err)
	}

	return ConnectionInfo{
		Context:           contextName,
		Cluster:           contextName,
		Connected:         true,
		KubernetesVersion: serverVersion.GitVersion,
		Platform:          serverVersion.Platform,
	}, nil
}
