(() => {
  let cachedMatches = [];

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  // ==========================================================================
  // Load Dynamic Classes Datalist
  // ==========================================================================
  async function loadDynamicClasses() {
    try {
      const data = await fetchJson('/api/classes');
      const datalist = document.getElementById('dynamic-classes-list');
      datalist.innerHTML = '';
      data.classes.forEach((cls) => {
        const option = document.createElement('option');
        option.value = cls;
        datalist.appendChild(option);
      });
    } catch (err) {
      console.error('Failed to load classes:', err);
    }
  }

  // ==========================================================================
  // Load Overview Metrics & Champion Banner
  // ==========================================================================
  async function loadOverview() {
    try {
      const data = await fetchJson('/api/overview');
      const container = document.getElementById('overview-stats');
      const cards = [
        { label: 'Registered Students', value: data.total_students, accent: 'text-emerald-400' },
        { label: 'Active Teams', value: data.active_teams, accent: 'text-sky-400' },
        { label: 'Total Fixtures', value: data.total_matches, accent: 'text-indigo-400' },
        { label: 'Completed Matches', value: data.finished_matches, accent: 'text-amber-400' }
      ];

      container.innerHTML = cards
        .map(
          (c) => `
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <p class="text-xs uppercase tracking-wider text-slate-400">${escapeHtml(c.label)}</p>
            <p class="text-2xl sm:text-3xl font-extrabold mt-1 ${c.accent}">${escapeHtml(c.value)}</p>
          </div>
        `
        )
        .join('');

      const championBanner = document.getElementById('champion-banner');
      if (data.champion) {
        document.getElementById('champion-team-name').textContent = data.champion.team_name;
        document.getElementById('champion-team-class').textContent = `Representing ${data.champion.class_name}`;
        championBanner.classList.remove('hidden');
      } else {
        championBanner.classList.add('hidden');
      }
    } catch (err) {
      console.error('Failed to load overview:', err);
    }
  }

  // ==========================================================================
  // Load & Dynamically Render Matches (with Conditional Stage Footer)
  // ==========================================================================
  async function loadMatches() {
    const container = document.getElementById('matches-container');
    const roundFilter = document.getElementById('round-filter');

    try {
      const data = await fetchJson('/api/matches');
      cachedMatches = data.matches || [];

      // Populate round filter dynamically
      const previousValue = roundFilter.value;
      const rounds = [...new Set(cachedMatches.map((m) => m.round_number))].sort((a, b) => a - b);
      roundFilter.innerHTML = '<option value="ALL">All Rounds</option>';
      rounds.forEach((r) => {
        const opt = document.createElement('option');
        opt.value = String(r);
        opt.textContent = `Round ${r}`;
        roundFilter.appendChild(opt);
      });
      if ([...roundFilter.options].some((o) => o.value === previousValue)) {
        roundFilter.value = previousValue;
      }

      renderMatches();
    } catch (err) {
      container.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">${escapeHtml(err.message)}</div>`;
    }
  }

  function renderMatches() {
    const container = document.getElementById('matches-container');
    const selectedRound = document.getElementById('round-filter').value;

    const filtered =
      selectedRound === 'ALL'
        ? cachedMatches
        : cachedMatches.filter((m) => String(m.round_number) === selectedRound);

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="bg-slate-900/60 border border-dashed border-slate-800 rounded-2xl p-10 text-center">
          <p class="text-slate-300 font-medium">No tournament matches scheduled yet.</p>
          <p class="text-xs text-slate-500 mt-1">Fixtures will appear here automatically once the administrator generates the bracket.</p>
        </div>
      `;
      return;
    }

    // Group matches by round_number
    const byRound = new Map();
    filtered.forEach((match) => {
      if (!byRound.has(match.round_number)) {
        byRound.set(match.round_number, []);
      }
      byRound.get(match.round_number).push(match);
    });

    container.innerHTML = '';

    for (const [roundNum, roundMatches] of byRound.entries()) {
      const roundSection = document.createElement('div');
      roundSection.className = 'space-y-3';

      const heading = document.createElement('div');
      heading.className = 'flex items-center justify-between';
      heading.innerHTML = `
        <h3 class="text-sm font-bold uppercase tracking-wider text-emerald-400">
          Round ${escapeHtml(roundNum)}
        </h3>
        <span class="text-xs text-slate-500">${roundMatches.length} Match(es)</span>
      `;
      roundSection.appendChild(heading);

      const grid = document.createElement('div');
      grid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4';

      roundMatches.forEach((match) => {
        const isFinished = match.status === 'FINISHED';
        const team1Won = isFinished && match.winner_team_id === match.team1_id;
        const team2Won = isFinished && match.winner_team_id === match.team2_id;

        const card = document.createElement('div');
        card.className =
          'bg-slate-900 border border-slate-800 rounded-xl overflow-hidden flex flex-col justify-between shadow-sm hover:border-slate-700 transition';

        const statusBadge = isFinished
          ? '<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">FINISHED</span>'
          : '<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">PENDING</span>';

        const bodyHtml = `
          <div class="p-4 space-y-3">
            <div class="flex items-center justify-between text-xs text-slate-400">
              <span>Match #${escapeHtml(match.id)} &bull; Round ${escapeHtml(match.round_number)}</span>
              ${statusBadge}
            </div>

            <div class="space-y-2">
              <!-- Team 1 Row -->
              <div class="flex items-center justify-between p-2.5 rounded-lg ${
                team1Won
                  ? 'bg-emerald-500/15 border border-emerald-500/40'
                  : 'bg-slate-950/70 border border-slate-800/80'
              }">
                <div class="min-w-0 pr-2">
                  <div class="flex items-center gap-1.5">
                    <p class="text-sm font-semibold truncate ${
                      team1Won ? 'text-emerald-300' : 'text-white'
                    }">
                      ${escapeHtml(match.team1_name)}
                    </p>
                    ${
                      team1Won
                        ? '<span class="text-[10px] font-bold uppercase px-1.5 py-0.2 rounded bg-emerald-500 text-slate-950">WIN</span>'
                        : ''
                    }
                  </div>
                  <p class="text-xs text-slate-400 truncate">${escapeHtml(match.team1_class)}</p>
                </div>
                <div class="text-base font-extrabold tabular-nums ${
                  team1Won ? 'text-emerald-300' : 'text-slate-300'
                }">
                  ${match.team1_score !== null ? escapeHtml(match.team1_score) : '-'}
                </div>
              </div>

              <!-- Team 2 Row -->
              <div class="flex items-center justify-between p-2.5 rounded-lg ${
                team2Won
                  ? 'bg-emerald-500/15 border border-emerald-500/40'
                  : 'bg-slate-950/70 border border-slate-800/80'
              }">
                <div class="min-w-0 pr-2">
                  <div class="flex items-center gap-1.5">
                    <p class="text-sm font-semibold truncate ${
                      team2Won ? 'text-emerald-300' : 'text-white'
                    }">
                      ${escapeHtml(match.team2_name)}
                    </p>
                    ${
                      team2Won
                        ? '<span class="text-[10px] font-bold uppercase px-1.5 py-0.2 rounded bg-emerald-500 text-slate-950">WIN</span>'
                        : ''
                    }
                  </div>
                  <p class="text-xs text-slate-400 truncate">${escapeHtml(match.team2_class)}</p>
                </div>
                <div class="text-base font-extrabold tabular-nums ${
                  team2Won ? 'text-emerald-300' : 'text-slate-300'
                }">
                  ${match.team2_score !== null ? escapeHtml(match.team2_score) : '-'}
                </div>
              </div>
            </div>
          </div>
        `;

        card.innerHTML = bodyHtml;

        // Conditional Stage Footer Rendering (Requirement 3.5)
        // Render footer bar ONLY if stage_type is 'SEMIFINAL' or 'FINAL'
        if (match.stage_type === 'SEMIFINAL' || match.stage_type === 'FINAL') {
          const footerBar = document.createElement('div');
          const isFinal = match.stage_type === 'FINAL';
          footerBar.className = isFinal
            ? 'px-4 py-2 text-center text-xs font-extrabold tracking-widest uppercase bg-amber-500/20 text-amber-300 border-t border-amber-500/40'
            : 'px-4 py-2 text-center text-xs font-extrabold tracking-widest uppercase bg-indigo-500/20 text-indigo-300 border-t border-indigo-500/40';
          footerBar.textContent = match.stage_type;
          card.appendChild(footerBar);
        }

        grid.appendChild(card);
      });

      roundSection.appendChild(grid);
      container.appendChild(roundSection);
    }
  }

  // ==========================================================================
  // Load & Dynamically Render Active Teams Roster
  // ==========================================================================
  async function loadTeams() {
    const container = document.getElementById('teams-container');
    try {
      const data = await fetchJson('/api/teams');
      const teams = data.teams || [];

      if (teams.length === 0) {
        container.innerHTML = `
          <div class="col-span-full bg-slate-900/60 border border-dashed border-slate-800 rounded-xl p-8 text-center text-sm text-slate-400">
            No active teams formed yet. Register students above to get paired.
          </div>
        `;
        return;
      }

      container.innerHTML = teams
        .map(
          (team) => `
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
            <div class="flex items-start justify-between gap-2">
              <div>
                <h3 class="text-sm font-bold text-white">${escapeHtml(team.team_name)}</h3>
                <span class="inline-block mt-1 text-[11px] font-medium px-2 py-0.5 rounded bg-slate-800 text-emerald-400">
                  ${escapeHtml(team.class_name)}
                </span>
              </div>
              <span class="text-xs text-slate-500">#${escapeHtml(team.id)}</span>
            </div>

            <div class="border-t border-slate-800 pt-2.5 space-y-1.5 text-xs">
              <div class="flex items-center justify-between text-slate-300">
                <span>1. ${escapeHtml(team.player1_name)}</span>
                <span class="text-slate-500 font-mono">${escapeHtml(team.player1_code)}</span>
              </div>
              <div class="flex items-center justify-between text-slate-300">
                <span>2. ${escapeHtml(team.player2_name)}</span>
                <span class="text-slate-500 font-mono">${escapeHtml(team.player2_code)}</span>
              </div>
            </div>
          </div>
        `
        )
        .join('');
    } catch (err) {
      container.innerHTML = `<div class="col-span-full text-sm text-rose-400">${escapeHtml(err.message)}</div>`;
    }
  }

  // ==========================================================================
  // Student Registration Form Submission
  // ==========================================================================
  document.getElementById('registration-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const feedback = document.getElementById('registration-feedback');
    const payload = {
      name: document.getElementById('reg-name').value.trim(),
      class_name: document.getElementById('reg-class').value.trim(),
      roll: document.getElementById('reg-roll').value.trim(),
      mobile: document.getElementById('reg-mobile').value.trim()
    };

    try {
      const data = await fetchJson('/api/students/register', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      const s = data.student;
      feedback.className =
        'mt-5 p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-sm space-y-1';
      feedback.innerHTML = `
        <p class="font-bold text-emerald-300">Registration Confirmed!</p>
        <p class="text-slate-200">
          Assigned Student ID:
          <span class="font-mono font-bold text-white bg-slate-950 px-2 py-0.5 rounded border border-emerald-500/40">
            ${escapeHtml(s.generated_student_id)}
          </span>
        </p>
        <p class="text-xs text-slate-300">
          ${escapeHtml(s.name)} &bull; ${escapeHtml(s.class_name)} &bull; Roll: ${escapeHtml(s.roll)}
        </p>
      `;
      feedback.classList.remove('hidden');
      e.target.reset();

      await Promise.all([loadOverview(), loadDynamicClasses()]);
    } catch (err) {
      feedback.className =
        'mt-5 p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-sm text-rose-300';
      feedback.textContent = err.message;
      feedback.classList.remove('hidden');
    }
  });

  // ==========================================================================
  // Student Registration & Team Lookup
  // ==========================================================================
  document.getElementById('student-lookup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = document.getElementById('lookup-query').value.trim();
    const resultsBox = document.getElementById('student-lookup-results');

    try {
      const data = await fetchJson(`/api/students/lookup?q=${encodeURIComponent(q)}`);
      if (!data.students.length) {
        resultsBox.innerHTML =
          '<p class="text-xs text-slate-400">No matching student records found.</p>';
        return;
      }

      resultsBox.innerHTML = data.students
        .map(
          (st) => `
          <div class="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs space-y-1">
            <div class="flex items-center justify-between">
              <span class="font-bold text-white">${escapeHtml(st.name)}</span>
              <span class="font-mono text-emerald-400">${escapeHtml(st.generated_student_id)}</span>
            </div>
            <p class="text-slate-400">${escapeHtml(st.class_name)} &bull; Roll: ${escapeHtml(st.roll)}</p>
            <p class="text-slate-300">
              Team Status:
              ${
                st.team_name
                  ? `<span class="text-sky-400 font-semibold">${escapeHtml(st.team_name)}</span>`
                  : '<span class="text-amber-400">Awaiting Team Pairing</span>'
              }
            </p>
          </div>
        `
        )
        .join('');
    } catch (err) {
      resultsBox.innerHTML = `<p class="text-xs text-rose-400">${escapeHtml(err.message)}</p>`;
    }
  });

  // ==========================================================================
  // Inquiry Submission & Tracking
  // ==========================================================================
  document.getElementById('inquiry-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const feedback = document.getElementById('inquiry-feedback');
    const payload = {
      student_reference: document.getElementById('inq-ref').value.trim(),
      mobile: document.getElementById('inq-mobile').value.trim(),
      description: document.getElementById('inq-desc').value.trim()
    };

    try {
      const data = await fetchJson('/api/inquiries', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      feedback.className =
        'mt-4 p-3.5 rounded-lg bg-sky-500/15 border border-sky-500/40 text-xs text-sky-200';
      feedback.textContent = `Inquiry #${data.inquiry.id} logged. Use your reference to track updates.`;
      feedback.classList.remove('hidden');
      e.target.reset();
    } catch (err) {
      feedback.className =
        'mt-4 p-3.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300';
      feedback.textContent = err.message;
      feedback.classList.remove('hidden');
    }
  });

  document.getElementById('inquiry-track-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ref = document.getElementById('inquiry-track-ref').value.trim();
    const resultsBox = document.getElementById('inquiry-track-results');

    try {
      const data = await fetchJson(`/api/inquiries/track?ref=${encodeURIComponent(ref)}`);
      if (!data.inquiries.length) {
        resultsBox.innerHTML = '<p class="text-xs text-slate-400">No inquiries found for that reference.</p>';
        return;
      }

      resultsBox.innerHTML = data.inquiries
        .map(
          (inq) => `
          <div class="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs space-y-1.5">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-white">Ticket #${escapeHtml(inq.id)} (${escapeHtml(inq.student_reference)})</span>
              <span class="px-2 py-0.5 rounded font-semibold ${
                inq.status === 'RESOLVED'
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-amber-500/15 text-amber-300'
              }">${escapeHtml(inq.status)}</span>
            </div>
            <p class="text-slate-300">${escapeHtml(inq.description)}</p>
            ${
              inq.admin_reply
                ? `<div class="p-2 rounded bg-slate-900 border border-slate-800 text-emerald-300">Admin Reply: ${escapeHtml(inq.admin_reply)}</div>`
                : ''
            }
          </div>
        `
        )
        .join('');
    } catch (err) {
      resultsBox.innerHTML = `<p class="text-xs text-rose-400">${escapeHtml(err.message)}</p>`;
    }
  });

  // ==========================================================================
  // Event Listeners & Initial Hydration
  // ==========================================================================
  document.getElementById('round-filter').addEventListener('change', renderMatches);
  document.getElementById('refresh-public-btn').addEventListener('click', refreshAll);

  async function refreshAll() {
    await Promise.all([
      loadOverview(),
      loadDynamicClasses(),
      loadMatches(),
      loadTeams()
    ]);
  }

  refreshAll();
})();