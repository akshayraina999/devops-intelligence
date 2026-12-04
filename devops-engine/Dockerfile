# syntax=docker/dockerfile:1.7
FROM golang:1.25-alpine AS builder

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

COPY cmd ./cmd
COPY internal ./internal
COPY pkg ./pkg

RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/devops-engine ./cmd/server

FROM alpine:3.21
RUN addgroup -S devops && adduser -S -G devops devops
USER devops
WORKDIR /home/devops

COPY --from=builder /out/devops-engine /usr/local/bin/devops-engine

ENV DEVOPS_BIND_ADDR=0.0.0.0:8080 \
    DEVOPS_RATE_LIMIT_RPM=300

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O- http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/usr/local/bin/devops-engine"]
