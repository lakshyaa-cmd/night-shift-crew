# Night Shift Crew

A team of AI agents that works overnight on a real open-source repo: for each weak file it writes tests, proves they catch bugs (planted ones and the repo's real past ones), fixes safe SonarQube issues, and opens one small SonarQube-approved PR. In the morning it leaves an honest shift-handover report.

Built for the WeMakeDevs **Night Shift** hackathon with **Tirion** (Sonar's coding agent) and **Omega** (Future AGI's agent framework).

> Work in progress. Setup, agent roles, how to run and the pull-the-plug test will be documented here as the build lands.

## SonarQube checks
SonarQube Cloud's **Free plan does not include Vortex** (SonarQube inside Tirion is a paid add-on). So every Tirion edit is checked locally with [eslint-plugin-sonarjs](https://github.com/SonarSource/SonarJS) and Tirion `/review`, and each PR gets the real SonarQube Cloud scan in CI; the crew only accepts a PR whose quality gate passes. Each PR in the morning report shows its verification chain: Sonar picked the file → sonarjs + `/review` checked the edit → PR gate passed → issue keys closed.

## AI tools used
- **Tirion** wrote the crew's code.
- **Claude** helped with planning, specs, Tirion prompts, CI config, docs and code review.

## License
MIT, see [LICENSE](LICENSE).
