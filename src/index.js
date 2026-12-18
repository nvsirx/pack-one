// Pack One — New Starter Context Pack (Codegeist 2026, Apps for Business Teams)
//
// One Rovo agent + one GET action. This function does ALL the work:
//   1. Resolve the person (Jira user search REST) or fall back to the asker.
//   2. Curated Teamwork Graph queries only (no raw Cypher).
//   3. Return a pre-formatted markdown pack. The LLM only presents it.
//
// Honest-empty rule: a section with no graph data says so and says what to
// seed. Nothing in the pack is invented.

import api, { route } from '@forge/api';

const DONE_STATUSES = new Set(['done', 'closed', 'resolved', 'cancelled', 'canceled']);

// ---------------------------------------------------------------------------
// Teamwork Graph helper
// ---------------------------------------------------------------------------

// Every operation name must be shaped company_operation
// (company >= 3 chars, operation >= 4 chars). HTTP 200 can still carry a
// GraphQL `errors` array, so always check it.
async function twg(operationName, query, variables, attempt = 0) {
  try {
    const response = await api
      .asUser()
      .requestTeamworkGraph(query, variables, operationName);
    const json =
      response && typeof response.json === 'function'
        ? await response.json()
        : response;

    if (json?.errors?.length) {
      const message = json.errors.map((e) => e.message).join('; ');
      console.log(`[dayone] ${operationName} graph errors: ${message}`);
      // Transient graph permission outage: retry once after a short delay.
      if (attempt < 3 && /temporarily unavailable/i.test(message)) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        return twg(operationName, query, variables, attempt + 1);
      }
      return { nodes: [], error: message };
    }

    const field = Object.values(json?.data ?? {})[0];
    const nodes = (field?.edges ?? [])
      .map((edge) => edge?.node)
      .filter(Boolean); // null nodes happen (e.g. permission-filtered rows)
    console.log(`[dayone] ${operationName}: ${nodes.length} node(s)`);
    return { nodes, error: null };
  } catch (err) {
    console.log(`[dayone] ${operationName} failed: ${err?.message ?? err}`);
    return { nodes: [], error: String(err?.message ?? err) };
  }
}

const Q = {
  userTeams: `query dayone_userTeams($userId: ID!) {
    atlassianUserInTeams(userId: $userId, first: 25) {
      edges { node { ... on AtlassianTeam { id displayName } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  teamMembers: `query dayone_teamMembers($teamAri: ID!) {
    atlassianTeamMembers(teamAri: $teamAri, first: 25) {
      edges { node { ... on AtlassianUser { accountId name } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  teamSpaces: `query dayone_teamSpaces($teamAri: ID!) {
    spacesByAtlassianTeam(teamAri: $teamAri, first: 25) {
      edges {
        node {
          __typename
          ... on JiraSpace { id jiraKey: key jiraName: name webUrl }
          ... on ConfluenceSpace { id confluenceKey: key confluenceName: name webUrl }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  spaceWork: `query dayone_spaceWork($spaceAri: ID!) {
    jiraSpaceWorkItems(spaceAri: $spaceAri, first: 10) {
      edges {
        node {
          ... on JiraWorkItem { id key summary webUrl status { name } }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  assignedWork: `query dayone_assignedWork($userId: ID!) {
    atlassianUserAssignedJiraWorkItems(userId: $userId, first: 10) {
      edges {
        node {
          ... on JiraWorkItem { id key summary webUrl status { name } }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  goalsAndProjects: `query dayone_goalsAndProjects($userId: ID!) {
    atlassianUserGoalsAndProjects(userId: $userId, first: 10) {
      edges {
        node {
          __typename
          ... on AtlassianGoal { id name url }
          ... on AtlassianProject { id name url }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`,
};

const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;

// ---------------------------------------------------------------------------
// Person resolution (Jira REST, as the asker — they only find who they can see)
// ---------------------------------------------------------------------------

async function findPerson(text) {
  const res = await api
    .asUser()
    .requestJira(
      route`/rest/api/3/user/search?query=${text}&maxResults=10`,
    );
  if (!res.ok) {
    console.log(`[dayone] user search HTTP ${res.status}`);
    return { matches: [], error: `Jira user search failed (HTTP ${res.status})` };
  }
  const users = (await res.json()).filter(
    (u) => u.accountType === 'atlassian' && u.active !== false,
  );
  const needle = text.trim().toLowerCase();
  const exact = users.filter(
    (u) =>
      u.displayName?.toLowerCase() === needle ||
      u.emailAddress?.toLowerCase() === needle,
  );
  return { matches: exact.length ? exact : users, error: null };
}

async function personName(accountId) {
  try {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/user?accountId=${accountId}`);
    return res.ok ? (await res.json()).displayName : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Markdown helpers
// ---------------------------------------------------------------------------

const esc = (s) => String(s ?? '').replace(/([[\]])/g, '\\$1');
const link = (label, url) => (url ? `[${esc(label)}](${url})` : esc(label));
const bullets = (items) => items.map((i) => `- ${i}`).join('\n');

// ---------------------------------------------------------------------------
// The action
// ---------------------------------------------------------------------------

export async function getOnboardingContext(payload, context) {
  const GENERIC_PERSON = new Set(['me','myself','i','the new starter','new starter']);
  const rawPerson = payload?.person?.trim() || null;
  const personInput = rawPerson && !GENERIC_PERSON.has(rawPerson.toLowerCase()) ? rawPerson : null;
  const GENERIC_TEAM = new Set(['my team','our team','the team','team','my teams','their team','his team','her team']);
  const rawTeam = payload?.team?.trim() || null;
  const teamInput = rawTeam && !GENERIC_TEAM.has(rawTeam.toLowerCase()) ? rawTeam : null;
  const askerAccountId =
    payload?.context?.accountId || context?.accountId || null;
  const notes = [];

  console.log(
    `[dayone] start person=${personInput ?? '(asker)'} team=${teamInput ?? '(any)'}`,
  );

  // 1. Resolve whose pack this is.
  let anchor = null;
  if (personInput) {
    const { matches, error } = await findPerson(personInput);
    if (error) notes.push(error);
    if (matches.length === 0) {
      return [
        `## Pack One Context Pack`,
        ``,
        `I could not find a person matching "${esc(personInput)}" that you can see in Jira.`,
        `Check the spelling, or try their email address. No pack was built, so nothing here is guessed.`,
      ].join('\n');
    }
    if (matches.length > 1) {
      return [
        `## Pack One Context Pack`,
        ``,
        `"${esc(personInput)}" matches more than one person. Which one did you mean?`,
        ``,
        bullets(matches.slice(0, 5).map((u) => esc(u.displayName))),
        ``,
        `Reply with the full name or email and I will build the pack.`,
      ].join('\n');
    }
    anchor = { accountId: matches[0].accountId, name: matches[0].displayName };
  } else if (askerAccountId) {
    anchor = {
      accountId: askerAccountId,
      name: (await personName(askerAccountId)) || 'you',
    };
  } else {
    return 'Pack One could not tell who is asking, so no pack was built. Try again from Rovo Chat.';
  }
  console.log(`[dayone] anchor accountId=${anchor.accountId}`);

  // 2. Which team?
  const teamsResult = await twg('dayone_userTeams', Q.userTeams, {
    userId: userAri(anchor.accountId),
  });
  if (teamsResult.error) notes.push(`Teams lookup: ${teamsResult.error}`);
  const teams = teamsResult.nodes.filter((t) => t.id && t.displayName);

  if (teams.length === 0) {
    if (teamsResult.error) {
      return emptyPack(anchor, notes, [
        `The Teamwork Graph could not be read just now, so no pack was built. This is usually temporary.`,
        `Please ask again in a minute.`,
      ]);
    }
    return emptyPack(anchor, notes, [
      `No team found for ${esc(anchor.name)} in the Teamwork Graph.`,
      `To fix: add them to a team (Atlassian Home / People), link the team's Jira and Confluence spaces, then wait a few minutes for the graph to index and ask again.`,
    ]);
  }

  let team = null;
  if (teamInput) {
    const needle = teamInput.toLowerCase();
    team =
      teams.find((t) => t.displayName.toLowerCase() === needle) ||
      teams.find((t) => t.displayName.toLowerCase().includes(needle)) ||
      null;
    if (!team) {
      return [
        `## Pack One Context Pack`,
        ``,
        `${esc(anchor.name)} is not in a team matching "${esc(teamInput)}" that you can see. Their teams are:`,
        ``,
        bullets(teams.map((t) => esc(t.displayName))),
        ``,
        `Reply with one of these team names and I will build the pack.`,
      ].join('\n');
    }
  } else if (teams.length === 1) {
    team = teams[0];
  } else {
    return [
      `## Pack One Context Pack`,
      ``,
      `${esc(anchor.name)} belongs to ${teams.length} teams. Which team is this pack for?`,
      ``,
      bullets(teams.map((t) => esc(t.displayName))),
      ``,
      `Reply with the team name and I will build the pack.`,
    ].join('\n');
  }
  console.log(`[dayone] team=${team.displayName} (${team.id})`);

  // 3. Gather the pack in parallel.
  const [membersResult, spacesResult, goalsResult] = await Promise.all([
    twg('dayone_teamMembers', Q.teamMembers, { teamAri: team.id }),
    twg('dayone_teamSpaces', Q.teamSpaces, { teamAri: team.id }),
    twg('dayone_goalsAndProjects', Q.goalsAndProjects, {
      userId: userAri(anchor.accountId),
    }),
  ]);
  for (const [label, r] of [
    ['Team members', membersResult],
    ['Linked spaces', spacesResult],
    ['Goals', goalsResult],
  ]) {
    if (r.error) notes.push(`${label}: ${r.error}`);
  }

  const members = membersResult.nodes.filter((m) => m.name && !/(^|[-_ ])bot$/i.test(m.name.trim()));
  const spaces = spacesResult.nodes
    .map((s) => ({ ...s, key: s.jiraKey || s.confluenceKey, name: s.jiraName || s.confluenceName }))
    .filter((s) => s.id && s.name);
  const jiraSpaces = spaces.filter((s) => s.__typename === 'JiraSpace');
  const goals = goalsResult.nodes.filter((g) => g.name);

  // 4. Current work: recent items in the team's Jira spaces (max 3 spaces).
  let work = [];
  let workSource = null;
  for (const space of jiraSpaces.slice(0, 3)) {
    const r = await twg('dayone_spaceWork', Q.spaceWork, {
      spaceAri: space.id,
    });
    if (r.error) notes.push(`Work in ${space.name}: ${r.error}`);
    work.push(...r.nodes);
  }
  if (work.length) workSource = `recent work in ${team.displayName}'s Jira spaces`;

  if (!work.length) {
    const r = await twg('dayone_assignedWork', Q.assignedWork, {
      userId: userAri(anchor.accountId),
    });
    if (r.error) notes.push(`Assigned work: ${r.error}`);
    work = r.nodes;
    if (work.length) workSource = `work currently assigned to ${anchor.name}`;
  }

  const seen = new Set();
  const openWork = work
    .filter((w) => w.key && w.summary)
    .filter((w) => !DONE_STATUSES.has((w.status?.name ?? '').toLowerCase()))
    .filter((w) => (seen.has(w.key) ? false : seen.add(w.key)))
    .slice(0, 8);

  // 5. Format the pack. Empty sections say so — they are never filled in.
  const notFound = [];
  const sections = [
    `## Pack One Context Pack — ${esc(anchor.name)} joining ${esc(team.displayName)}`,
    ``,
    `### Who to meet`,
    members.length
      ? bullets(
          members
            .slice(0, 10)
            .map((m) =>
              m.accountId === anchor.accountId
                ? `${esc(m.name)} (new starter)`
                : esc(m.name),
            ),
        )
      : `_No team members returned by the graph yet._`,
    ``,
    `### Where work lives`,
    spaces.length
      ? bullets(
          spaces.map(
            (s) =>
              `${link(s.name, s.webUrl)} — ${s.__typename === 'JiraSpace' ? 'Jira' : 'Confluence'} space${s.key ? ` (${esc(s.key)})` : ''}`,
          ),
        )
      : `_No Jira or Confluence spaces are linked to this team yet._`,
    ``,
    `### What the team is doing now`,
    openWork.length
      ? [
          `_Source: ${esc(workSource)}._`,
          ``,
          bullets(
            openWork.map(
              (w) =>
                `${link(`${w.key}: ${w.summary}`, w.webUrl)}`,
            ),
          ),
        ].join('\n')
      : `_No open work items returned by the graph yet._`,
    ``,
    `### Goals`,
    goals.length
      ? bullets(
          goals
            .slice(0, 5)
            .map(
              (g) =>
                `${link(g.name, g.url)} — ${g.__typename === 'AtlassianProject' ? 'project' : 'goal'}`,
            ),
        )
      : `_No goals or projects returned for ${esc(anchor.name)} yet._`,
  ];

  if (!members.length) notFound.push('Team members');
  if (!spaces.length) notFound.push('Linked Jira/Confluence spaces');
  if (!openWork.length) notFound.push('Open work items');
  if (!goals.length) notFound.push('Goals/projects');

  sections.push(
    ``,
    `### Not found`,
    notFound.length
      ? bullets(
          notFound.map(
            (n) =>
              `${n} — nothing returned. It may not exist yet, may not be linked to the team, or you may not have access to it.`,
          ),
        )
      : `Nothing missing — every section above came back with data.`,
  );

  if (notes.length) {
    sections.push(
      ``,
      `_Graph notes (for the person running Pack One): ${notes.join(' | ')}_`,
    );
  }

  const pack = sections.join('\n');
  console.log(`[dayone] pack built: ${pack.length} chars, missing=${notFound.join(',') || 'none'}`);
  return pack;
}

function emptyPack(anchor, notes, lines) {
  const sections = [
    `## Pack One Context Pack — ${esc(anchor.name)}`,
    ``,
    `### Who to meet`,
    `_Not found yet._`,
    ``,
    `### Where work lives`,
    `_Not found yet._`,
    ``,
    `### What the team is doing now`,
    `_Not found yet._`,
    ``,
    `### Goals`,
    `_Not found yet._`,
    ``,
    `### Not found`,
    bullets(lines),
  ];
  if (notes.length) {
    sections.push(``, `_Graph notes: ${notes.join(' | ')}_`);
  }
  return sections.join('\n');
}
