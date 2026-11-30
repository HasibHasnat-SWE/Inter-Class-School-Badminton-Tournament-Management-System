(() => {
  let allStudents = [];
  let unpairedStudents = [];
  let allMatches = [];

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
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  function showToast(message, isError = false) {
    const toast = document.getElementById('admin-toast');
    toast.className = isError
      ? 'p-4 rounded-xl text-sm font-medium bg-rose-500/15 border border-rose-500/40 text-rose-200'
      : 'p-4 rounded-xl text-sm font-medium bg-emerald-500/15 border border-emerald-500/40 text-emerald-200';
    toast.textContent = message;
    toast.classList.remove('hidden');
    setTimeout(() => {
      toast.classList.add('hidden');
    }, 5000);
  }

  // ==========================================================================
  // Session Check & Authentication
  // ==========================================================================
  async function checkSession() {
    try {
      const data = await fetchJson('/api/admin/me');
      document.getElementById('login-view').classList.add('hidden');
      document.getElementById('dashboard-view').classList.remove('hidden');
      document.getElementById('admin-logout-btn').classList.remove('hidden');
      document.getElementById('admin-session-label').textContent = `Logged in as ${data.admin.username}`;
      await refreshDashboard();
    } catch {
      document.getElementById('login-view').classList.remove('hidden');
      document.getElementById('dashboard-view').classList.add('hidden');
      document.getElementById('admin-logout-btn').classList.add('hidden');
      document.getElementById('admin-session-label').textContent = 'Authentication Required';
    }
  }

  document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorBox = document.getElementById('login-error');
    errorBox.classList.add('hidden');

    try {
      await fetchJson('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          username: document.getElementById('login-username').value.trim(),
          password: document.getElementById('login-password').value
        })
      });
      e.target.reset();
      await checkSession();
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.classList.remove('hidden');
    }
  });

  document.getElementById('admin-logout-btn').addEventListener('click', async () => {
    await fetchJson('/api/admin/logout', { method: 'POST' });
    await checkSession();
  });

  // ==========================================================================
  // Dashboard Data Loaders
  // ==========================================================================
  async function loadTeamStats() {
    const stats = await fetchJson('/api/admin/team-stats');

    const parityEl = document.getElementById('parity-status-text');
    parityEl.textContent = stats.parity_message;
    parityEl.className = stats.is_even
      ? 'text-sm font-medium text-emerald-400 mt-1'
      : 'text-sm font-medium text-amber-300 mt-1';

    document.getElementById('round-progression-text').textContent =
      stats.next_round_message || 'Round 1 has not started yet.';

    document.getElementById('btn-generate-knockout').disabled = !stats.can_generate_knockout;
    document.getElementById('btn-generate-next-round').disabled = !stats.can_generate_next_round;

    const kpis = [
      { label: 'Active Teams', value: stats.active_team_count, color: stats.is_even ? 'text-emerald-400' : 'text-amber-400' },
      { label: 'Unpaired Students', value: stats.unpaired_student_count, color: 'text-sky-400' },
      { label: 'Current Round', value: stats.current_round === 0 ? 'Not Started' : `Round ${stats.current_round}`, color: 'text-indigo-400' },
      { label: 'Pending Matches', value: stats.pending_in_current_round, color: 'text-rose-400' }
    ];

    document.getElementById('admin-kpi-grid').innerHTML = kpis
      .map(
        (k) => `
        <div class="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
          <p class="text-[11px] uppercase tracking-wider text-slate-400">${escapeHtml(k.label)}</p>
          <p class="text-xl font-extrabold mt-1 ${k.color}">${escapeHtml(k.value)}</p>
        </div>
      `
      )
      .join('');
  }

  async function loadUnpairedAndTeams() {
    const [unpairedData, teamsData] = await Promise.all([
      fetchJson('/api/admin/unpaired-students'),
      fetchJson('/api/admin/teams')
    ]);

    unpairedStudents = unpairedData.unpaired_students || [];
    document.getElementById('unpaired-badge').textContent = `${unpairedStudents.length} Unpaired`;

    // Populate Unpaired Students Pool UI
    const unpairedContainer = document.getElementById('unpaired-students-list');
    if (unpairedStudents.length === 0) {
      unpairedContainer.innerHTML =
        '<p class="col-span-full text-xs text-slate-400">All registered students are currently paired into teams.</p>';
    } else {
      unpairedContainer.innerHTML = unpairedStudents
        .map(
          (st) => `
          <div class="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs flex items-center justify-between">
            <div>
              <p class="font-semibold text-white">${escapeHtml(st.name)}</p>
              <p class="text-slate-400">${escapeHtml(st.class_name)} &bull; Roll: ${escapeHtml(st.roll)}</p>
            </div>
            <span class="font-mono text-[11px] text-amber-300">${escapeHtml(st.generated_student_id)}</span>
          </div>
        `
        )
        .join('');
    }

    // Populate dropdowns for manual pairing & wildcard pairing
    const p1Select = document.getElementById('pair-player1');
    const p2Select = document.getElementById('pair-player2');
    const wcExistingP1 = document.getElementById('wc-existing-p1');

    const optionsHtml = unpairedStudents
      .map(
        (st) =>
          `<option value="${st.id}">${escapeHtml(st.name)} (${escapeHtml(st.class_name)} - Roll ${escapeHtml(st.roll)}) [${escapeHtml(st.generated_student_id)}]</option>`
      )
      .join('');

    p1Select.innerHTML = unpairedStudents.length
      ? `<option value="">-- Select Player 1 --</option>${optionsHtml}`
      : '<option value="">No unpaired students available</option>';

    p2Select.innerHTML = unpairedStudents.length
      ? `<option value="">-- Select Player 2 --</option>${optionsHtml}`
      : '<option value="">No unpaired students available</option>';

    wcExistingP1.innerHTML = `<option value="">-- Create 2 New Wildcard Players --</option>${optionsHtml}`;

    // Populate Active Teams Table
    const teamsTbody = document.getElementById('admin-teams-tbody');
    const teams = teamsData.teams || [];

    if (teams.length === 0) {
      teamsTbody.innerHTML =
        '<tr><td colspan="6" class="py-6 text-center text-slate-400">No active teams found.</td></tr>';
    } else {
      teamsTbody.innerHTML = teams
        .map(
          (t) => `
          <tr class="hover:bg-slate-800/40">
            <td class="py-3 px-3 font-mono text-slate-400">#${escapeHtml(t.id)}</td>
            <td class="py-3 px-3 font-semibold text-white">${escapeHtml(t.team_name)}</td>
            <td class="py-3 px-3 text-emerald-400">${escapeHtml(t.class_name)}</td>
            <td class="py-3 px-3 text-slate-300">${escapeHtml(t.player1_name)} <span class="text-slate-500">(${escapeHtml(t.player1_code)})</span></td>
            <td class="py-3 px-3 text-slate-300">${escapeHtml(t.player2_name)} <span class="text-slate-500">(${escapeHtml(t.player2_code)})</span></td>
            <td class="py-3 px-3 text-right">
              <button data-eradicate-id="${t.id}" data-team-name="${escapeHtml(t.team_name)}"
                class="eradicate-team-btn px-2.5 py-1 rounded bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/30 text-rose-300 font-semibold">
                Eradicate
              </button>
            </td>
          </tr>
        `
        )
        .join('');
    }
  }

  async function loadMatchesAdmin() {
    const data = await fetchJson('/api/matches');
    allMatches = data.matches || [];

    const matchSelect = document.getElementById('score-match-select');
    const pendingMatches = allMatches.filter((m) => m.status === 'PENDING');

    if (pendingMatches.length === 0) {
      matchSelect.innerHTML = '<option value="">No PENDING matches available</option>';
      document.getElementById('score-winner-select').innerHTML = '';
    } else {
      matchSelect.innerHTML =
        '<option value="">-- Select a Pending Match --</option>' +
        pendingMatches
          .map(
            (m) =>
              `<option value="${m.id}">Round ${m.round_number} (${m.stage_type}) - Match #${m.id}: ${escapeHtml(m.team1_name)} vs ${escapeHtml(m.team2_name)}</option>`
          )
          .join('');
    }

    const listContainer = document.getElementById('admin-matches-list');
    if (allMatches.length === 0) {
      listContainer.innerHTML =
        '<p class="text-xs text-slate-400">No matches generated yet.</p>';
      return;
    }

    listContainer.innerHTML = allMatches
      .map((m) => {
        const isFinished = m.status === 'FINISHED';
        return `
          <div class="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div class="space-y-1">
              <div class="flex items-center gap-2">
                <span class="font-bold text-emerald-400">Round ${escapeHtml(m.round_number)}</span>
                <span class="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold">${escapeHtml(m.stage_type)}</span>
                <span class="text-slate-500">Match #${escapeHtml(m.id)}</span>
              </div>
              <p class="text-sm font-semibold text-white">
                ${escapeHtml(m.team1_name)} <span class="text-slate-500">vs</span> ${escapeHtml(m.team2_name)}
              </p>
              ${
                isFinished
                  ? `<p class="text-emerald-300">Score: ${escapeHtml(m.team1_score)} : ${escapeHtml(m.team2_score)} &bull; Winner: <strong>${escapeHtml(m.winner_team_name)}</strong></p>`
                  : '<p class="text-amber-300">Status: PENDING</p>'
              }
            </div>
            <div>
              ${
                !isFinished
                  ? `<button data-select-match-id="${m.id}" class="quick-score-btn px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/40 border border-emerald-500/40 text-emerald-300 font-semibold">Enter Score</button>`
                  : '<span class="px-2.5 py-1 rounded bg-emerald-500/15 text-emerald-400 font-semibold">FINISHED</span>'
              }
            </div>
          </div>
        `;
      })
      .join('');
  }

  async function loadStudentsAdmin() {
    const data = await fetchJson('/api/admin/students');
    allStudents = data.students || [];
    renderStudentsTable();
  }

  function renderStudentsTable() {
    const filter = document.getElementById('admin-student-search').value.trim().toLowerCase();
    const tbody = document.getElementById('admin-students-tbody');

    const filtered = !filter
      ? allStudents
      : allStudents.filter(
          (s) =>
            (s.generated_student_id || '').toLowerCase().includes(filter) ||
            s.name.toLowerCase().includes(filter) ||
            s.class_name.toLowerCase().includes(filter) ||
            s.roll.toLowerCase().includes(filter)
        );

    if (filtered.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="7" class="py-6 text-center text-slate-400">No students match your search.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (s) => `
        <tr class="hover:bg-slate-800/40">
          <td class="py-3 px-3 font-mono text-emerald-400">${escapeHtml(s.generated_student_id)}</td>
          <td class="py-3 px-3 font-semibold text-white">${escapeHtml(s.name)}</td>
          <td class="py-3 px-3 text-slate-300">${escapeHtml(s.class_name)}</td>
          <td class="py-3 px-3 text-slate-300">${escapeHtml(s.roll)}</td>
          <td class="py-3 px-3 text-slate-400">${escapeHtml(s.mobile)}</td>
          <td class="py-3 px-3">
            ${
              s.team_name
                ? `<span class="text-sky-400 font-medium">${escapeHtml(s.team_name)}</span>`
                : '<span class="text-slate-500">Unpaired</span>'
            }
          </td>
          <td class="py-3 px-3 text-right">
            <button data-edit-student-id="${s.id}" class="edit-student-btn px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium">
              Edit
            </button>
          </td>
        </tr>
      `
      )
      .join('');
  }

  async function loadInquiriesAdmin() {
    const data = await fetchJson('/api/admin/inquiries');
    const list = document.getElementById('admin-inquiries-list');
    const inquiries = data.inquiries || [];

    if (inquiries.length === 0) {
      list.innerHTML = '<p class="text-xs text-slate-400">No student inquiries submitted.</p>';
      return;
    }

    list.innerHTML = inquiries
      .map(
        (inq) => `
        <div class="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span class="font-bold text-white">Inquiry #${escapeHtml(inq.id)}</span>
              <span class="text-slate-400 ml-2">Ref: <strong class="text-slate-200">${escapeHtml(inq.student_reference)}</strong> &bull; Mobile: ${escapeHtml(inq.mobile)}</span>
            </div>
            <span class="px-2.5 py-0.5 rounded font-semibold ${
              inq.status === 'RESOLVED'
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-amber-500/15 text-amber-300'
            }">${escapeHtml(inq.status)}</span>
          </div>

          <p class="text-slate-300 bg-slate-900/80 p-3 rounded-lg border border-slate-800/80">${escapeHtml(inq.description)}</p>

          <div class="flex flex-col sm:flex-row gap-2">
            <input id="reply-input-${inq.id}" type="text" value="${escapeHtml(inq.admin_reply || '')}" placeholder="Write admin resolution note..."
              class="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white" />
            <button data-resolve-inquiry-id="${inq.id}" class="resolve-inquiry-btn px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold">
              Save &amp; Mark Resolved
            </button>
          </div>
        </div>
      `
      )
      .join('');
  }

  async function refreshDashboard() {
    await Promise.all([
      loadTeamStats(),
      loadUnpairedAndTeams(),
      loadMatchesAdmin(),
      loadStudentsAdmin(),
      loadInquiriesAdmin()
    ]);
  }

  // ==========================================================================
  // Event Handlers for Admin Actions
  // ==========================================================================

  // Tabs switching
  document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.admin-tab-btn').forEach((b) => {
        b.className = 'admin-tab-btn px-4 py-2 rounded-lg text-sm font-semibold bg-slate-900 text-slate-300 hover:bg-slate-800';
      });
      btn.className = 'admin-tab-btn px-4 py-2 rounded-lg text-sm font-semibold bg-emerald-600 text-white';

      const targetId = btn.getAttribute('data-tab');
      document.querySelectorAll('.admin-tab-panel').forEach((panel) => {
        panel.classList.toggle('hidden', panel.id !== targetId);
      });
    });
  });

  // Auto-Pair Same-Class Teams
  document.getElementById('btn-generate-teams').addEventListener('click', async () => {
    try {
      const res = await fetchJson('/api/admin/generate-teams', { method: 'POST' });
      showToast(res.message);
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Generate Knockout Matches (Round 1) & Generate Next Round
  async function handleGenerateMatches() {
    try {
      const res = await fetchJson('/api/admin/generate-matches', { method: 'POST' });
      showToast(res.message);
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  document.getElementById('btn-generate-knockout').addEventListener('click', handleGenerateMatches);
  document.getElementById('btn-generate-next-round').addEventListener('click', handleGenerateMatches);

  // Toggle Manual Pair vs Wildcard Forms
  document.getElementById('mode-pair-btn').addEventListener('click', () => {
    document.getElementById('manual-pair-form').classList.remove('hidden');
    document.getElementById('wildcard-team-form').classList.add('hidden');
    document.getElementById('mode-pair-btn').className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white';
    document.getElementById('mode-wildcard-btn').className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300';
  });

  document.getElementById('mode-wildcard-btn').addEventListener('click', () => {
    document.getElementById('wildcard-team-form').classList.remove('hidden');
    document.getElementById('manual-pair-form').classList.add('hidden');
    document.getElementById('mode-wildcard-btn').className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 text-white';
    document.getElementById('mode-pair-btn').className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300';
  });

  document.getElementById('wc-existing-p1').addEventListener('change', (e) => {
    const hasExisting = Boolean(e.target.value);
    document.getElementById('wc-p1-name-wrapper').classList.toggle('hidden', hasExisting);
  });

  // Manual Pair Form Submit
  document.getElementById('manual-pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await fetchJson('/api/admin/teams', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'pair',
          player1_id: Number(document.getElementById('pair-player1').value),
          player2_id: Number(document.getElementById('pair-player2').value),
          team_name: document.getElementById('pair-team-name').value.trim()
        })
      });
      showToast(res.message);
      e.target.reset();
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Wildcard Form Submit
  document.getElementById('wildcard-team-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await fetchJson('/api/admin/teams', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'wildcard',
          class_name: document.getElementById('wc-class').value.trim(),
          existing_player1_id: document.getElementById('wc-existing-p1').value || null,
          player1_name: document.getElementById('wc-p1-name').value.trim(),
          player2_name: document.getElementById('wc-p2-name').value.trim(),
          team_name: document.getElementById('wc-team-name').value.trim()
        })
      });
      showToast(res.message);
      e.target.reset();
      document.getElementById('wc-p1-name-wrapper').classList.remove('hidden');
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Eradicate Team Button Delegation
  document.getElementById('admin-teams-tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('.eradicate-team-btn');
    if (!btn) return;

    const teamId = btn.getAttribute('data-eradicate-id');
    const teamName = btn.getAttribute('data-team-name');
    if (!confirm(`Eradicate team "${teamName}" and return both players to the unpaired pool?`)) {
      return;
    }

    try {
      const res = await fetchJson(`/api/admin/teams/${teamId}`, { method: 'DELETE' });
      showToast(res.message);
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Match Selection for Scoring
  function populateScoringFormForMatch(matchId) {
    const match = allMatches.find((m) => String(m.id) === String(matchId));
    const winnerSelect = document.getElementById('score-winner-select');
    const t1Label = document.getElementById('score-team1-label');
    const t2Label = document.getElementById('score-team2-label');

    if (!match) {
      winnerSelect.innerHTML = '';
      t1Label.textContent = 'Team 1 Score';
      t2Label.textContent = 'Team 2 Score';
      return;
    }

    t1Label.textContent = `${match.team1_name} Score`;
    t2Label.textContent = `${match.team2_name} Score`;
    winnerSelect.innerHTML = `
      <option value="">-- Select Winner --</option>
      <option value="${match.team1_id}">${escapeHtml(match.team1_name)} (${escapeHtml(match.team1_class)})</option>
      <option value="${match.team2_id}">${escapeHtml(match.team2_name)} (${escapeHtml(match.team2_class)})</option>
    `;
  }

  document.getElementById('score-match-select').addEventListener('change', (e) => {
    populateScoringFormForMatch(e.target.value);
  });

  document.getElementById('admin-matches-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.quick-score-btn');
    if (!btn) return;
    const matchId = btn.getAttribute('data-select-match-id');
    const selectEl = document.getElementById('score-match-select');
    selectEl.value = matchId;
    populateScoringFormForMatch(matchId);
  });

  // Submit Match Score
  document.getElementById('match-result-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const matchId = document.getElementById('score-match-select').value;
    if (!matchId) return;

    try {
      const res = await fetchJson(`/api/admin/matches/${matchId}/result`, {
        method: 'PUT',
        body: JSON.stringify({
          team1_score: document.getElementById('score-team1-input').value.trim(),
          team2_score: document.getElementById('score-team2-input').value.trim(),
          winner_team_id: Number(document.getElementById('score-winner-select').value)
        })
      });
      showToast(res.message);
      e.target.reset();
      populateScoringFormForMatch('');
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Student Search & Edit Modal
  document.getElementById('admin-student-search').addEventListener('input', renderStudentsTable);

  document.getElementById('admin-students-tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('.edit-student-btn');
    if (!btn) return;
    const studentId = Number(btn.getAttribute('data-edit-student-id'));
    const student = allStudents.find((s) => s.id === studentId);
    if (!student) return;

    document.getElementById('edit-student-id').value = student.id;
    document.getElementById('edit-student-name').value = student.name;
    document.getElementById('edit-student-class').value = student.class_name;
    document.getElementById('edit-student-roll').value = student.roll;
    document.getElementById('edit-student-mobile').value = student.mobile;
    document.getElementById('edit-student-modal').classList.remove('hidden');
  });

  document.getElementById('close-edit-modal').addEventListener('click', () => {
    document.getElementById('edit-student-modal').classList.add('hidden');
  });

  document.getElementById('edit-student-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('edit-student-id').value;
    try {
      const res = await fetchJson(`/api/admin/students/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: document.getElementById('edit-student-name').value.trim(),
          class_name: document.getElementById('edit-student-class').value.trim(),
          roll: document.getElementById('edit-student-roll').value.trim(),
          mobile: document.getElementById('edit-student-mobile').value.trim()
        })
      });
      document.getElementById('edit-student-modal').classList.add('hidden');
      showToast(res.message);
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Resolve Inquiry
  document.getElementById('admin-inquiries-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('.resolve-inquiry-btn');
    if (!btn) return;
    const id = btn.getAttribute('data-resolve-inquiry-id');
    const reply = document.getElementById(`reply-input-${id}`).value.trim();

    try {
      const res = await fetchJson(`/api/admin/inquiries/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          status: 'RESOLVED',
          admin_reply: reply
        })
      });
      showToast(res.message);
      await loadInquiriesAdmin();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Initialize
  checkSession();
})();