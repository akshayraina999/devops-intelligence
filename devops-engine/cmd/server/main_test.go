package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/akshayraina999/devops-intelligence/devops-engine/internal/kubernetes"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func TestWriteSliceResponsePagination(t *testing.T) {
	items := []string{"a", "b", "c", "d", "e"}

	// Without query params -> returns plain JSON array (backward compatible).
	req := httptest.NewRequest(http.MethodGet, "/api/v1/clusters/minikube/pods", nil)
	rec := httptest.NewRecorder()
	writeSliceResponse(rec, req, items)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	var plain []string
	if err := json.Unmarshal(rec.Body.Bytes(), &plain); err != nil {
		t.Fatalf("expected array response: %v", err)
	}
	if len(plain) != 5 {
		t.Fatalf("expected 5 items, got %d", len(plain))
	}

	// With limit & offset -> returns paginated envelope.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/clusters/minikube/pods?limit=2&offset=2", nil)
	rec = httptest.NewRecorder()
	writeSliceResponse(rec, req, items)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	var page PaginatedResponse[string]
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("expected paginated response: %v", err)
	}
	if page.Total != 5 || page.Limit != 2 || page.Offset != 2 || !page.HasMore {
		t.Fatalf("unexpected page metadata: %+v", page)
	}
	if len(page.Items) != 2 || page.Items[0] != "c" || page.Items[1] != "d" {
		t.Fatalf("unexpected page items: %v", page.Items)
	}

	// Invalid limit -> 400.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/clusters/minikube/pods?limit=0", nil)
	rec = httptest.NewRecorder()
	writeSliceResponse(rec, req, items)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for limit=0, got %d", rec.Code)
	}
}

func TestWriteKubernetesErrorStatusMapping(t *testing.T) {
	cases := []struct {
		name       string
		err        error
		wantStatus int
	}{
		{
			name:       "missing context name",
			err:        kubernetes.ErrContextRequired,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "unknown kubeconfig context",
			err:        kubernetes.ErrContextNotFound,
			wantStatus: http.StatusNotFound,
		},
		{
			name:       "deadline exceeded",
			err:        context.DeadlineExceeded,
			wantStatus: http.StatusGatewayTimeout,
		},
		{
			name:       "forbidden",
			err:        apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "api", nil),
			wantStatus: http.StatusForbidden,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			writeKubernetesError(rec, tc.err)
			if rec.Code != tc.wantStatus {
				t.Fatalf("expected status %d, got %d", tc.wantStatus, rec.Code)
			}
		})
	}
}
