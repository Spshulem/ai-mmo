# Demo quickstart

```bash
cp .env.example .env
chmod 600 .env
./scripts/setup-playerbots-runtime.sh
./scripts/extract-client.sh all
./scripts/bring-up.sh
./scripts/soul-demo-check.sh
```

Open `http://127.0.0.1:8787/inspector`, paste the locally configured
`SIDECAR_INTERNAL_TOKEN`, and select **Connect**. The token is retained only in
page memory.

For a remote private host, tunnel the loopback sidecar instead of publishing it:

```bash
ssh -N -L 8787:127.0.0.1:8787 your-private-host
```

Run the client-driven checklist printed by:

```bash
./scripts/verify-soul-demo.sh
```
