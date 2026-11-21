package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"time"

	"github.com/akshayraina999/devops-intelligence/devops-engine/internal/kubernetes"
)

func main() {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{
			"status":  "healthy",
			"service": "devops-engine",
		})
	})

	mux.HandleFunc("GET /api/v1/clusters/contexts", func(w http.ResponseWriter, r *http.Request) {
		result, err := kubernetes.DiscoverContexts()
		if err != nil {
			log.Printf("Context discovery failed: %v", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{
				"error": "Unable to discover Kubernetes contexts",
			})
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/connection", func(w http.ResponseWriter, r *http.Request) {
		contextName := r.PathValue("context")

		result, err := kubernetes.CheckConnection(contextName)
		if err != nil {
			log.Printf("Connection check failed: %v", err)
			writeJSON(w, http.StatusBadGateway, map[string]string{
				"error": "Unable to connect to the selected Kubernetes cluster",
			})
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	// Read-only Kubernetes inspection endpoints.
	mux.HandleFunc("GET /api/v1/clusters/{context}/nodes", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListNodes(ctx, client)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/namespaces", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListNamespaces(ctx, client)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/pods", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		namespace := r.URL.Query().Get("namespace")

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListPods(ctx, client, namespace)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/events", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		namespace := r.URL.Query().Get("namespace")

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListEvents(ctx, client, namespace)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	server := &http.Server{
		Addr:              "127.0.0.1:8080",
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Println("DevOps Engine starting on http://127.0.0.1:8080")

	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("Server failed: %v", err)
	}
}

func writeKubernetesError(w http.ResponseWriter, err error) {
	log.Printf("Kubernetes inspection failed: %v", err)

	writeJSON(w, http.StatusBadGateway, map[string]string{
		"error": "Kubernetes inspection request failed",
	})
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)

	if err := json.NewEncoder(w).Encode(data); err != nil {
		log.Printf("JSON response encoding failed: %v", err)
	}
}
