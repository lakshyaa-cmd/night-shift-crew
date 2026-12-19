# Night Shift Crew

A team of AI agents that works overnight on a real open-source repo: for each weak file it writes tests, proves they catch bugs (planted ones and the repo's real past ones), fixes safe SonarQube issues, and opens one small SonarQube-approved PR. In the morning it leaves an honest shift-handover report.

Built for the WeMakeDevs **Night Shift** hackathon with **Tirion** (Sonar's coding agent) and **Omega** (Future AGI's agent framework).

> Work in progress. Setup, agent roles, how to run and the pull-the-plug test will be documented here as the build lands.

## AI tools used
- **Tirion** wrote the crew's code.
- **Claude** helped with planning, specs, Tirion prompts, CI config, docs and code review.

## License
MIT, see [LICENSE](LICENSE).
