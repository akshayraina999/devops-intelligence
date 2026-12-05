import { aiRequest } from "./aiApi";

export type GitProviderType = "github" | "gitlab";

export interface GitIntegrationStatus {
  provider: GitProviderType;
  base_url: string;
  configured: boolean;
  auth_source: "stored" | "env" | "none" | string;
  auth_type: "pat" | "env" | "none" | string;
  label: string;
  token_last4: string;
  account_login: string;
  scopes: string;
  validated_at: string;
  updated_at: string;
}

export interface GitIntegrationListResponse {
  items: GitIntegrationStatus[];
}

export interface ConnectGitIntegrationPayload {
  provider: GitProviderType;
  token: string;
  base_url?: string;
  label?: string;
  validate_token?: boolean;
}

export function listGitIntegrations(): Promise<GitIntegrationListResponse> {
  return aiRequest<GitIntegrationListResponse>("/api/v1/integrations/git");
}

export function connectGitIntegration(
  payload: ConnectGitIntegrationPayload,
): Promise<GitIntegrationStatus> {
  return aiRequest<GitIntegrationStatus>("/api/v1/integrations/git", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      provider: payload.provider,
      token: payload.token.trim(),
      base_url: payload.base_url?.trim() || undefined,
      label: payload.label?.trim() || undefined,
      validate_token: payload.validate_token ?? true,
    }),
  });
}

export function disconnectGitIntegration(
  provider: GitProviderType,
  baseUrl?: string,
): Promise<{ disconnected: boolean; provider: string; fallback_status?: GitIntegrationStatus }> {
  const query = baseUrl?.trim()
    ? `?base_url=${encodeURIComponent(baseUrl.trim())}`
    : "";
  return aiRequest<{
    disconnected: boolean;
    provider: string;
    fallback_status?: GitIntegrationStatus;
  }>(`/api/v1/integrations/git/${encodeURIComponent(provider)}${query}`, {
    method: "DELETE",
  });
}
