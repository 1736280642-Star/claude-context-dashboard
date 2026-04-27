# Security Policy

## Supported Versions

This project is currently in early-stage development. Security fixes are applied on the latest codebase.

## Reporting a Vulnerability

Please report vulnerabilities privately via GitHub Security Advisory / Private Vulnerability Reporting.

- Do **not** open public issues for vulnerability reports.
- Include reproduction steps, impact, and affected components.
- If possible, include a minimal proof-of-concept and suggested mitigation.

## Response Process

- Initial response target: within 72 hours
- Triage and severity assessment: as soon as reproducible details are available
- Fix timeline: depends on severity and exploitability
- Disclosure: coordinated disclosure after fix is available

## Scope Notes

This repository contains a proxy that can handle authenticated upstream API traffic. Treat deployment and credentials as sensitive:

- Never commit secrets
- Restrict backend exposure
- Prefer HTTPS and strict origin controls
