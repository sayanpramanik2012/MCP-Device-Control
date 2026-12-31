# Contributing to MCP Device Controller

Thanks for your interest in improving **MCP Device Controller**!

## Workflow (Issue → Branch → Pull Request)

1. **Open an Issue first:** Use the structured **Bug Report** or **Feature Request** form. Blank issues are disabled so every report includes reproducible details.
2. **Create a branch from `main`:**
   ```bash
   git checkout -b fix/issue-<number>-short-description
   ```
3. **Make focused, clean changes:** Keep diffs scoped to the issue. Never hardcode personal domains, IPs, tokens, or secrets—use environment variables and update `.env.example` when adding new options.
4. **Verify locally before opening a PR:**
   ```bash
   npm run check
   bash -n download/install-completion2.sh
   python3 -m py_compile download/install-native.py oauth-gateway/relay_gateway.py oauth-gateway/trusted_context.py
   ```
5. **Open a Pull Request into `main`:** Fill out the PR template, reference the issue (`Fixes #<number>`), and wait for CI checks and maintainer review. Only the repository maintainer merges into `main`.

## Security Reports
Do **not** report security issues in public Issues or Pull Requests. See [SECURITY.md](SECURITY.md).