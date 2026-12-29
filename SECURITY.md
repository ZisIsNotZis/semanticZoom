# Security policy

semanticZoom runs entirely in your browser and talks only to the OpenAI-compatible
endpoint you configure. Please report vulnerabilities privately rather than in a
public issue:

- Use GitHub's private vulnerability reporting:
  https://github.com/ZisIsNotZis/semanticZoom/security/advisories/new

Supported versions:

| Version | Supported |
| --- | --- |
| 1.x | yes |

Please include the version, browser/OS, configuration (never a real API token),
a minimal document that reproduces the issue and the observed behaviour. Imported
documents are treated as untrusted input: scripts are stripped with DOMPurify,
HTML is sanitised and no `eval`/dynamic script execution is used.
