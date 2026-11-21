package kubernetes

import (
	"fmt"
	"sort"

	"k8s.io/client-go/tools/clientcmd"
)

type ContextInfo struct {
	Name      string `json:"name"`
	Cluster   string `json:"cluster"`
	Namespace string `json:"namespace"`
	Server    string `json:"server"`
	Current   bool   `json:"current"`
}

type ContextsResponse struct {
	CurrentContext string        `json:"current_context"`
	Contexts       []ContextInfo `json:"contexts"`
}

// DiscoverContexts reads the user's kubeconfig files and discovers
// the Kubernetes contexts available to the DevOps Engine.
//
// It supports the default ~/.kube/config and KUBECONFIG
// environment variable containing multiple config files.
func DiscoverContexts() (ContextsResponse, error) {
	loadingRules := clientcmd.NewDefaultClientConfigLoadingRules()

	config, err := loadingRules.Load()
	if err != nil {
		return ContextsResponse{}, fmt.Errorf("load kubeconfig: %w", err)
	}

	currentContext := config.CurrentContext
	contexts := make([]ContextInfo, 0, len(config.Contexts))

	for name, context := range config.Contexts {
		if context == nil {
			continue
		}

		namespace := context.Namespace
		if namespace == "" {
			namespace = "default"
		}

		server := ""

		if cluster, exists := config.Clusters[context.Cluster]; exists && cluster != nil {
			server = cluster.Server
		}

		contexts = append(contexts, ContextInfo{
			Name:      name,
			Cluster:   context.Cluster,
			Namespace: namespace,
			Server:    server,
			Current:   name == currentContext,
		})
	}

	sort.Slice(contexts, func(i, j int) bool {
		return contexts[i].Name < contexts[j].Name
	})

	return ContextsResponse{
		CurrentContext: currentContext,
		Contexts:       contexts,
	}, nil
}
