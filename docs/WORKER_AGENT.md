# Vortex Worker Agent

The Worker Agent is a small Node.js service for a Linux physical host. It initiates outbound HTTPS requests to Vortex Cloud, authenticates with one host-scoped bearer token, sends heartbeats, leases commands, executes them using the local `ctr` CLI, and reports results. It does not open an inbound network port.

## Requirements

- Linux host with containerd installed and running.
- Node.js 20 or newer.
- The `ctr` CLI matching the installed containerd.
- Network egress to the Vortex Cloud HTTPS endpoint.
- An operator-enrolled host token.
- A registry allowlist. Images must be pinned by immutable SHA-256 digest.

The agent intentionally does not support arbitrary bind mounts, privileged containers, host networking, environment-secret injection, or resource limits through this initial CLI adapter. If a workload requests unsupported options, it fails closed. Do not use this initial agent for untrusted multi-tenant workloads until OCI resource limits, namespaces, seccomp/AppArmor, image-signature verification, and stronger isolation have been implemented and tested.

## Enroll a host

1. Apply `db/migrations/002_infrastructure_workers.sql` to the Vortex Cloud PostgreSQL database and deploy the control-plane API.
2. Set `VORTEX_OPERATOR_EMAILS` on the control plane to the operator's authenticated account email.
3. Sign in and call `POST /api/operator/hosts` with JSON such as:
   ```json
   { "name": "vortex-node-01", "capabilities": ["containerd", "persistent-workloads"] }
   ```
4. Copy the returned `token` immediately. It is shown only once. Never paste it into GitHub, chat, logs, or a public issue.
5. Install Node.js 20+, containerd, and `ctr` on the physical host.

## Install as a service

From a checked-out copy of this repository, install the application files at the path used by the systemd unit:

```sh
sudo install -d -m 0755 /opt/vortex-cloud
sudo cp -a . /opt/vortex-cloud/
sudo useradd --system --home /var/lib/vortex-worker --shell /usr/sbin/nologin vortex-worker
sudo install -d -m 0750 -o root -g vortex-worker /etc/vortex-worker
sudo install -m 0600 deploy/worker-agent/vortex-worker.env.example /etc/vortex-worker/worker.env
sudo install -m 0644 deploy/worker-agent/vortex-worker.service /etc/systemd/system/vortex-worker.service
```

Edit `/etc/vortex-worker/worker.env` with the real Cloud URL, one-time host token, and exact allowed registries. Set the correct `ctr` path and containerd socket. Add the service account to the group that can access the containerd socket; this grants substantial host-level power, so do not grant it to tenant workloads. Then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now vortex-worker
sudo systemctl status vortex-worker
sudo journalctl -u vortex-worker -f
```

The service unit assumes a `containerd` group exists and that the `ctr` binary is at `/usr/bin/ctr`; adjust for the host's distribution. Review local security policy before granting socket access.

## Supported command contract

- `provision`: pulls an allowlisted immutable image, creates a container with Vortex labels, and starts its task.
- `start`: starts an existing container task.
- `stop`: sends SIGTERM and deletes the task while retaining the container.
- `restart`: stops the task and starts it again.
- `destroy`: kills the task, deletes the task, then deletes the container.

The container ID is deterministically derived from the workload UUID. The agent invokes `ctr` with argument arrays and never invokes a shell. The image allowlist is mandatory. A failed command is reported to the control plane with a bounded error code.

## Current limitations and next hardening phase

- The initial adapter uses the containerd CLI rather than a native gRPC client.
- CPU and memory limits are now enforced through containerd OCI cgroup settings when `config.resources.cpuMillicores` and `config.resources.memoryMiB` are supplied. PID limits are not currently enforced.
- No automatic host token rotation endpoint exists yet. Disable the host and enroll a replacement token if credentials are compromised.
- No image signature verification, per-project namespace isolation, secret broker, or tenant-level quota manager is included yet.
- A `ctr` process timeout does not guarantee rollback of a partially completed container operation; inspect the host before retrying a failed provision.
- The API command lease is currently 60 seconds. Very long image pulls or operations may need lease renewal before production use.

Treat this as a controlled single-operator alpha, not production-ready multi-tenant hosting.


For resource profiles, tenant storage reservations, custom domains, reverse proxy and automatic TLS setup, see [`RESOURCE_QUOTAS_AND_DOMAINS.md`](./RESOURCE_QUOTAS_AND_DOMAINS.md).
