# Getting support

Use the channel that matches what you need. Only security vulnerabilities go
to a private channel; everything else is public.

## Start here

- **Install and first run:** [README.md](./README.md#get-started) and the
  [FAQ](./FAQ.md).
- **Tool catalog:** [site/content/docs/tools/index.mdx](./site/content/docs/tools/index.mdx).
- **Doc index:** [docs/README.md](./docs/README.md).
- **Coding agents:** [llms.txt](./llms.txt) is the agent index, and
  [AGENTS.md](./AGENTS.md) holds the rules agents follow in this repository.

## Ask a question

- Open a [GitHub Discussion](https://github.com/ashlrai/ashlr-plugin/discussions)
  for setup, usage, or design questions.
- Or open a [new issue](https://github.com/ashlrai/ashlr-plugin/issues/new/choose)
  and start the title with "Question:".
- Community chat: [Ashlr Engineering Lab](https://discord.gg/rtBcPuDJxG) on Discord.

Search existing discussions and issues first. Before asking, run
`ashlr-plugin doctor` (add `--json` if you are filing from an agent) and
include the output with secrets removed.

## Report a bug

Open a [bug report](https://github.com/ashlrai/ashlr-plugin/issues/new?template=bug_report.yml).
Include the plugin version (`ashlr-plugin --version`), the host (Claude Code,
Codex, Cursor, or another MCP client), the command you ran, and the output.
Redact credentials, tokens, and `phm_` mappings before posting.

## Request a feature

Open a [feature request](https://github.com/ashlrai/ashlr-plugin/issues/new?template=feature_request.yml).

## Report a security issue

**Do not open a public issue or discussion for a vulnerability.** Follow the
private process in [SECURITY.md](./SECURITY.md), or email
[security@ashlr.ai](mailto:security@ashlr.ai).

## Contribute a change

See [CONTRIBUTING.md](./CONTRIBUTING.md). New contributors should start with a
[`good first issue`](https://github.com/ashlrai/ashlr-plugin/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
Humans and coding agents follow the same path in
[Contribute from a fork with your own agent](./CONTRIBUTING.md#contribute-from-a-fork-with-your-own-agent).
Participation in any project space follows the
[Code of Conduct](./CODE_OF_CONDUCT.md).
