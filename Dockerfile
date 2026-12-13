# ---- stage 1: build the PWA ----
FROM node:22-alpine AS web
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---- stage 2: build the server ----
FROM golang:1.27-alpine AS server
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY logbook/ ./logbook/
COPY server/ ./server/
RUN CGO_ENABLED=0 go build -o /aviolog-server ./server

# ---- stage 3: runtime ----
FROM alpine:3.21
RUN apk add --no-cache git ca-certificates openssh-client
WORKDIR /data
COPY --from=server /aviolog-server /usr/local/bin/aviolog-server
COPY --from=web /app/web/dist /app/web/dist
ENV AVIOLOG_GIT_NAME=aviolog-bot \
    AVIOLOG_GIT_EMAIL=aviolog-bot@localhost \
    GIT_SSH_COMMAND="ssh -i /data/.ssh/deploy_key -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes"
EXPOSE 8080
VOLUME ["/data"]
CMD ["aviolog-server", "-addr", ":8080", "-flights", "/data/flights", "-web", "/app/web/dist"]