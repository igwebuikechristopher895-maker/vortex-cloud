# Vortex Cloud reverse proxy

Run a dedicated Caddy instance for Vortex Cloud with its admin API bound only to loopback. This deployment must own ports 80 and 443 on the public ingress host. Set `ACME_EMAIL` and persist Caddy's `/data` and `/config` volumes. Point custom domain A/AAAA records at this ingress host; permit inbound TCP 80 and 443. The API dynamically loads active domain routes through the loopback admin API. Caddy obtains and renews ACME certificates automatically after domain verification and successful public DNS/HTTP reachability.

Do not expose the Caddy admin API publicly. Run this as a dedicated Caddy instance because the Vortex manager replaces its active JSON config on each domain update. If you already have another Caddy configuration, do not point this manager at it.
