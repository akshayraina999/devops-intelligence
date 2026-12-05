package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/akshayraina999/devops-intelligence/devops-engine/internal/cicd"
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

func TestCicdCredentialsEndpoints(t *testing.T) {
	cicdClient := &cicd.Client{}
	upsertHandler := handleUpsertCicdCredentials(cicdClient)
	deleteHandler := handleDeleteCicdCredentials(cicdClient)

	body, _ := json.Marshal(cicdCredentialRequest{
		Provider: "github",
		BaseURL:  "https://github.enterprise.local",
		Token:    "github_pat_example1234",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/cicd/credentials", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	upsertHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on valid credential POST, got %d: %s", rec.Code, rec.Body.String())
	}

	var status cicd.ConfigStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("failed decoding ConfigStatus: %v", err)
	}
	if !status.GitHubConfigured || status.GitHubBaseURL != "https://github.enterprise.local/api/v3" {
		t.Fatalf("unexpected GitHub status after POST: %+v", status)
	}

	badReq := httptest.NewRequest(http.MethodPost, "/api/v1/cicd/credentials", bytes.NewBufferString(`{"provider":"github","token":""}`))
	badRec := httptest.NewRecorder()
	upsertHandler.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on empty token, got %d", badRec.Code)
	}

	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/cicd/credentials?provider=github", nil)
	delRec := httptest.NewRecorder()
	deleteHandler.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on DELETE, got %d", delRec.Code)
	}
	var cleared cicd.ConfigStatus
	if err := json.Unmarshal(delRec.Body.Bytes(), &cleared); err != nil {
		t.Fatalf("failed decoding cleared ConfigStatus: %v", err)
	}
	if cleared.GitHubConfigured {
		t.Fatalf("expected GitHubConfigured=false after DELETE, got %+v", cleared)
	}
}

func TestWriteCICDErrorStatusMapping(t *testing.T) {
	cases := []struct {
		name             string
		err              error
		wantStatus       int
		wantCode         string
		wantAuthRequired bool
	}{
		{
			name:             "401 unauthorized",
			err:              &cicd.APIError{Provider: "github", Kind: "unauthorized", HasToken: true, Message: "bad token"},
			wantStatus:       http.StatusUnauthorized,
			wantCode:         "unauthorized",
			wantAuthRequired: true,
		},
		{
			name:             "403 forbidden",
			err:              &cicd.APIError{Provider: "github", Kind: "forbidden", HasToken: true, Message: "missing scope"},
			wantStatus:       http.StatusForbidden,
			wantCode:         "forbidden",
			wantAuthRequired: true,
		},
		{
			name:             "404 without token suggests private repo",
			err:              &cicd.APIError{Provider: "github", Kind: "not_found", HasToken: false, Message: "private or missing"},
			wantStatus:       http.StatusNotFound,
			wantCode:         "private_or_not_found",
			wantAuthRequired: true,
		},
		{
			name:             "404 with token",
			err:              &cicd.APIError{Provider: "gitlab", Kind: "not_found", HasToken: true, Message: "missing"},
			wantStatus:       http.StatusNotFound,
			wantCode:         "not_found",
			wantAuthRequired: false,
		},
		{
			name:       "429 rate limited",
			err:        &cicd.APIError{Provider: "github", Kind: "rate_limited", Message: "throttled"},
			wantStatus: http.StatusTooManyRequests,
			wantCode:   "rate_limited",
		},
		{
			name:       "502 network failure",
			err:        &cicd.APIError{Provider: "gitlab", Kind: "network", Message: "dial error"},
			wantStatus: http.StatusBadGateway,
			wantCode:   "network",
		},
		{
			name:       "504 deadline exceeded",
			err:        context.DeadlineExceeded,
			wantStatus: http.StatusGatewayTimeout,
			wantCode:   "timeout",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			writeCICDError(rec, tc.err)
			if rec.Code != tc.wantStatus {
				t.Fatalf("expected status %d, got %d", tc.wantStatus, rec.Code)
			}
			var body cicdErrorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("expected JSON error body: %v", err)
			}
			if body.Code != tc.wantCode || body.AuthRequired != tc.wantAuthRequired {
				t.Fatalf("unexpected error payload: %+v", body)
			}
		})
	}
}
