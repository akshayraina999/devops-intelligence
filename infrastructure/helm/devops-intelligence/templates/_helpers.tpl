{{- define "devops-intelligence.fullname" -}}
{{- printf "%s" .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "devops-intelligence.labels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "devops-intelligence.secretName" -}}
{{- if .Values.security.existingSecretName -}}
{{- .Values.security.existingSecretName -}}
{{- else -}}
{{- printf "%s-secrets" (include "devops-intelligence.fullname" .) -}}
{{- end -}}
{{- end -}}

{{- define "devops-intelligence.serviceAccountName" -}}
{{- if .Values.serviceAccount.name -}}
{{- .Values.serviceAccount.name -}}
{{- else -}}
{{- printf "%s-sa" (include "devops-intelligence.fullname" .) -}}
{{- end -}}
{{- end -}}
