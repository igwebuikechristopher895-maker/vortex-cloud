# Bare-metal provisioning with Ansible

This playbook provisions a Debian/Ubuntu Linux node for the Vortex Cloud control plane and/or Worker Agent. It is infrastructure-as-code for machines you own or administer; it does not rent a free server or create electricity, bandwidth, public IP addresses, or physical capacity.

## Prerequisites

- A reachable Debian/Ubuntu host with SSH and sudo.
- A public DNS name and ingress IP; allow inbound TCP 80/443 and outbound HTTPS.
- Ansible on the controller.
- An existing operator OAuth app (Google/GitHub) and secrets.
- For automatic DNS: a Cloudflare API token with Zone:Read and DNS:Edit for the target zones. DNS automation is optional; leave `vortex_dns_provider` empty for manual TXT/A/AAAA records.
- For Worker Agent mode: enroll the machine using `POST /api/operator/hosts` after the control plane is running, then place its one-time token in the Ansible Vault variable `vortex_worker_token`.

Install the PostgreSQL collection and Python driver:

```sh
ansible-galaxy collection install -r deploy/ansible/requirements.yml
```

Create an inventory file outside Git and protect it. Example:

```ini
[vortex_nodes]
vortex-node-01 ansible_host=YOUR_PUBLIC_IP ansible_user=ubuntu
```

Create an encrypted vars file with `ansible-vault create deploy/ansible/vault.yml`. Required values:

- `vortex_db_user`, `vortex_db_password`, `vortex_db_name` (the password is URL-encoded for the database connection string)
- `vortex_auth_secret`, `vortex_master_key`
- `vortex_operator_emails` (list)
- OAuth client ID/secret values for enabled providers
- `vortex_cloud_domain` (the public control-plane hostname), `vortex_acme_email`, and `vortex_ingress_ipv4` (and optional `vortex_ingress_ipv6`)
- Optional `vortex_dns_provider: cloudflare` and `vortex_cloudflare_api_token`
- Optional `vortex_worker_token`, `vortex_cloud_url`, and `vortex_allowed_image_registries` when enabling the worker service

Run:

```sh
ansible-playbook -i inventory.ini deploy/ansible/site.yml --ask-vault-pass -e @deploy/ansible/vault.yml
```

The playbook installs Node.js 22, PostgreSQL, containerd and Caddy; creates the database role/database; checks out the GitHub default branch; installs production dependencies; applies the base and platform migrations; configures systemd restart-on-failure services; and enables Caddy. Set `vortex_worker_enabled: true` only after the host has been enrolled and its one-time token is in Vault.

## DNS and TLS

The Cloudflare adapter creates/updates the verification TXT record and apex A/AAAA records when ingress addresses are supplied. Other providers can implement the same `ensureRecord({domain,type,name,content})` contract and register in `src/dns/provider.js`. Caddy provisions ACME certificates only after public DNS resolves to this node and ports 80/443 are reachable. No provider token is committed to Git.

## Storage

Uploads use a streamed PUT to `/api/projects/:projectId/storage/objects` with a valid session and `Content-Length`. The API reserves quota before accepting bytes and stores the object under `STORAGE_ROOT`; failed writes release the reservation. This is local-disk storage on the control-plane node, not replicated/object storage. Back up `/var/lib/vortex-cloud/objects` and PostgreSQL together. A future multi-node storage backend should implement a durable object-store adapter.

## Important operational boundary

The playbook is repeatable, but initial DNS delegation, OAuth app creation, host enrollment, secret entry, router/firewall configuration, and power/network availability still require the operator. Keep the Caddy admin API bound to loopback. Never expose the containerd socket or worker bearer token to tenant workloads.

## Optional GitHub Actions continuous deployment

The CI workflow can deploy automatically after a successful validation when the repository variable `VORTEX_DEPLOY_ENABLED` is set to `true`. Configure these repository secrets first:

- `VORTEX_SSH_PRIVATE_KEY`: private key for the deployment SSH user.
- `VORTEX_SSH_KNOWN_HOSTS`: pre-verified SSH host-key line(s) for the node; do not disable host-key checking.
- `VORTEX_ANSIBLE_INVENTORY`: inventory text with a `[vortex_nodes]` group and the host's address and SSH user.
- `VORTEX_ANSIBLE_VAULT_FILE`: base64-encoded contents of the encrypted Ansible Vault YAML file.
- `VORTEX_ANSIBLE_VAULT_PASSWORD`: password that decrypts that Vault file.

The deployment job runs only on pushes (not pull requests), waits for CI and tests to pass, and serializes production deployments. Leave the repository variable unset/false until the host, inventory, SSH trust, and Vault secrets have been configured. No credentials are stored in Git.
