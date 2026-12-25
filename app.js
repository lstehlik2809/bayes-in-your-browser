import { quantile, buildModel, validateSettings, GROUPS, HIERARCHICAL_GROUPS } from './engine.js';
import { formatNumber as number } from './formatting.js';
const $ = (id) => document.getElementById(id);
const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let rows = [],
  analysis = 'proportion',
  worker = null,
  generation = 0,
  result = null;
const copy = {
  proportion: [
    'How common is attrition?',
    'Estimate the probability of a record marked Attrition = Yes. The data give no time window, so this is not an annual rate.',
    'Each group gets its own probability. Try grouping by department and compare the widths of the intervals.',
  ],
  compare: [
    'How does monthly income differ between groups?',
    'Compare geometric means, calculated by averaging log incomes and exponentiating. Income units are unspecified.',
    'The model divides group B’s geometric mean by group A’s. A ratio of 1 means equal geometric means. The comparison does not adjust for employee characteristics.',
  ],
  linear: [
    'What is associated with higher income?',
    'Use linear regression on log monthly income to estimate how geometric income varies with each predictor.',
    'Look at the income multiplier for a one standard deviation increase, or for overtime changing from No to Yes. Other selected predictors stay fixed.',
  ],
  logistic: [
    'What is associated with attrition?',
    'Logistic regression models the odds of Attrition = Yes. The data give no time window.',
    'An odds ratio compares odds at two predictor values, with the other predictors fixed. Odds equal the probability divided by one minus that probability.',
  ],
  ordinal: [
    'What is associated with higher ratings?',
    'Ordinal regression uses the order of the four responses without assuming equal spacing.',
    'The model estimates probabilities for the four categories at a reference profile. It assumes each predictor has the same odds ratio for being above any of the three cutoffs.',
  ],
  hierarchical: [
    'How does partial pooling change group estimates?',
    'Compare observed geometric monthly incomes with estimates from a hierarchical model. Groups share information through a common distribution.',
    'The model pulls uncertain estimates toward a typical group. Look for shifts in smaller groups and compare the intervals. With few groups, try both prior settings.',
  ],
};
// Keep one completed fit per example without copying or persisting the posterior draws.
const examples = new Map(Object.keys(copy).map(type => [type, {}]));
const panels = [...document.querySelectorAll('#analysis-panel details')];
const count = (n) => n.toLocaleString('en');
const human = (value) =>
  String(value)
    .replaceAll('_', ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('Over Time', 'Overtime');
const narrow = matchMedia('(max-width:850px)');
const expand = (on) => $('edit').setAttribute('aria-expanded', String(on));
$('edit').addEventListener('click', () => expand($('edit').getAttribute('aria-expanded') !== 'true'));
function placeExample() {
  // Keep the update visible when the mobile form is collapsed.
  if (narrow.matches) $('interpretation').before($('worked-example'));
  else $('dataset-badge').before($('worked-example'));
}
placeExample();
narrow.addEventListener('change', () => {
  expand(true);
  placeExample();
});
let initialRun = true;
const usesWarmup = (type) => ['logistic', 'ordinal', 'hierarchical'].includes(type);
function config() {
  const request = { type: analysis, department: $('department').value, prior: $('prior').value };
  if (!$('group-controls').hidden) request.groupBy = $('group-by').value;
  if (analysis === 'compare') Object.assign(request, { groupA: $('group-a').value, groupB: $('group-b').value });
  if (analysis === 'ordinal') request.outcome = $('ordinal-outcome').value;
  if (!$('predictor-controls').hidden)
    request.predictors = [...document.querySelectorAll('input[name=predictor]:checked')].map((c) => c.value);
  return request;
}
function settings() {
  return {
    warmup: usesWarmup(analysis) ? Number($('warmup').value) : 0,
    draws: Number($('draws').value),
    seed: Number($('seed').value),
    chains: 4,
  };
}
function setState(state, title, message) {
  $('export-button').hidden = state !== 'completed';
  const saved = examples.get(analysis).fit;
  $('restore-run').hidden = !saved || state === 'completed' || state === 'sampling';
  $('run-label').textContent = state === 'completed' ? 'Run again' : 'Run model';
  $('memory-note').hidden = state !== 'completed';
  $('analysis-description').hidden = state === 'completed';
  $('edit').textContent = state === 'sampling' ? 'Model settings and cancellation' : 'Edit model settings';
  if (state === 'error' || state === 'cancelled') expand(true);
  if (state === 'completed' && narrow.matches && $('edit').getAttribute('aria-expanded') === 'true') {
    expand(false);
    $('edit').scrollIntoView();
  }
  $('fit-state').dataset.state = state;
  $('state-title').textContent = title;
  $('state-message').textContent = message;
  $('fit-state').querySelector('.state-symbol').textContent =
    { loading: '○', ready: '○', sampling: '↻', completed: '✓', stale: '↺', error: '!', cancelled: '■' }[state] || '○';
}
function invalidate() {
  const hadFit = Boolean(worker || result);
  $('worked-example').hidden = true;
  generation++;
  if (worker) worker.terminate();
  worker = null;
  result = null;
  $('results').hidden = true;
  $('progress-area').hidden = true;
  $('empty-guide').hidden = false;
  $('cancel-button').hidden = true;
  $('run-button').disabled = !rows.length;
  $('export-button').disabled = true;
  if (rows.length)
    setState(
      hadFit ? 'stale' : 'ready',
      hadFit ? 'Settings changed' : 'Ready when you are',
      examples.get(analysis).fit ? 'Run the model with these settings or restore the last completed run.' : 'Select Run model to sample the posterior.',
    );
}
function updateGroups() {
  const groupSelect = $('group-by'),
    previous = groupSelect.value;
  const choices =
    analysis === 'hierarchical'
      ? HIERARCHICAL_GROUPS
      : analysis === 'proportion'
        ? ['Overall', ...GROUPS.filter((g) => g !== 'Attrition')]
        : GROUPS;
  groupSelect.replaceChildren(...choices.map((value) => new Option(human(value), value)));
  groupSelect.value = choices.includes(previous)
    ? previous
    : analysis === 'hierarchical'
      ? 'JobRole'
      : analysis === 'compare'
        ? 'Gender'
        : 'Overall';
  const filtered = rows.filter((r) => $('department').value === 'All' || r.Department === $('department').value),
    levels = [...new Set(filtered.map((r) => r[groupSelect.value]))].filter(Boolean).sort();
  const oldA = $('group-a').value,
    oldB = $('group-b').value;
  for (const id of ['group-a', 'group-b']) $(id).replaceChildren(...levels.map((v) => new Option(human(v), v)));
  $('group-a').value = levels.includes(oldA) ? oldA : (levels[0] ?? '');
  $('group-b').value = levels.includes(oldB) ? oldB : (levels[1] ?? levels[0] ?? '');
}
function refreshScope() {
  const scope = $('scope-note');
  scope.classList.remove('warn');
  try {
    const model = buildModel(rows, config());
    const { groups, categories, events } = model.observed;
    scope.textContent =
      `${count(model.n)} employees included` +
      (groups && groups.length > 1 ? ` across ${groups.length} groups` : '') +
      (events == null ? '' : ` · ${count(events)} marked Yes`);
    let observations;
    const table = (headers, entries) =>
      `<table><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${entries
        .map(
          ([label, ...cells]) =>
            `<tr><th scope="row">${escape(human(label))}</th>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`,
        )
        .join('')}</tbody></table>`;
    if (analysis === 'proportion') {
      observations = table(
        ['Group', 'Yes', 'Total', 'Share'],
        groups.map((g) => [g.label, count(g.events), count(g.n), number((100 * g.events) / g.n) + '%']),
      );
    } else if (groups) {
      observations = table(
        ['Group', 'Employees', 'Geometric mean'],
        groups.map((g, i) => {
          const logs = analysis === 'compare' ? model.y.filter((_, j) => model.X[j][1] === i) : null;
          return [g.label, count(g.n), number(g.geometricMean ?? Math.exp(logs.reduce((sum, v) => sum + v, 0) / g.n))];
        }),
      );
    } else if (categories) {
      observations = table(
        [human(model.observed.outcome), 'Employees', 'Share'],
        categories.map((c) => [`${c.category} · ${c.label}`, count(c.n), number((100 * c.n) / model.n) + '%']),
      );
    } else {
      observations =
        events == null
          ? `The geometric mean monthly income across ${count(model.n)} employees is ${number(Math.exp(model.y.reduce((sum, v) => sum + v, 0) / model.n))} income units.`
          : `${count(events)} of ${count(model.n)} records (${number((100 * events) / model.n)}%) show attrition.`;
    }
    $('observations').innerHTML = observations;
    $('guide-text').textContent = copy[analysis][2] + ' Select Run model to see the posterior estimates.';
    $('empty-guide').hidden = false;
  } catch (error) {
    scope.classList.add('warn');
    scope.textContent = error.message;
    $('empty-guide').hidden = true;
    setState('error', 'Check your selection', error.message);
  }
}
$('reset').addEventListener('click', () => {
  examples.set(analysis, {});
  invalidate();
  applyInputs();
});
function refreshExplanation() {
  const wide = $('prior').value === 'wide';
  $('prior').options[0].text = analysis === 'proportion' ? 'Uniform · Beta(1, 1)' : 'Default prior';
  $('prior').options[1].text = analysis === 'proportion' ? 'Boundary-weighted · Beta(0.5, 0.5)' : 'Wider prior';
  let html;
  if (analysis === 'proportion')
    html = `<p>Each included outcome is Bernoulli with probability p. Each group gets its own independent prior.</p><p><strong>${wide ? 'Beta(0.5, 0.5)' : 'Beta(1, 1)'}</strong> prior. ${wide ? 'This puts more mass near 0 and 1 than a uniform prior; it is not uniformly less informative.' : 'This is uniform on the probability scale.'} The posterior is Beta(prior α + Yes, prior β + No).</p><p>We draw directly from that posterior in four independently seeded streams. Exact sampling needs no warmup. Grouping does not create a hierarchical model.</p>`;
  else if (analysis === 'logistic')
    html = `<p>Attritionᵢ ~ Bernoulli(logistic(β₀ + Xᵢβ)). Proper independent Normal priors: intercept β₀ ~ N(0, ${wide ? '5' : '2.5'}²); each slope β ~ N(0, ${wide ? '2.5' : '1'}²).</p><p>MALA proposals use a fixed inverse-Hessian preconditioner at the posterior mode, with a Metropolis–Hastings correction. Step size adapts only during discarded warmup. Retained draws never adapt.</p><p>An odds ratio is a multiplier of odds, not of probability or risk. The reference probability uses included-row mean continuous predictors and Overtime = No when selected. All-one-outcome data are supported by the proper prior.</p>`;
  else if (analysis === 'ordinal')
    html = `<p>Pr(Yᵢ ≤ k) = logistic(cₖ − Xᵢβ), k = 1, 2, 3. There is no separate intercept. Thresholds are ordered: c₂ = c₁ + exp(g₂), c₃ = c₂ + exp(g₃).</p><p>Independent priors: c₁ ~ N(−1.5, ${wide ? '2.5' : '1.5'}²), g₂ and g₃ ~ N(log(1.5), ${wide ? '.9' : '.5'}²), slopes β ~ N(0, ${wide ? '2.5' : '1'}²). Priors are directly on the sampled log gaps, so no additional change-of-variable Jacobian is needed.</p><p><strong>Positive slopes mean greater odds of being above any cutoff.</strong> The proportional-odds assumption gives each predictor one slope shared across the three cutoffs. Category codes 1–4 express order; equal spacing is not assumed, and absent categories are retained.</p><p>A fixed, regularized posterior-mode Hessian preconditions MALA proposals. Every proposal has the full forward/reverse Metropolis correction; step-size adaptation occurs only in discarded warmup.</p><p>Category probabilities use continuous predictors at their included-row means and Overtime = No. They are not population averages, and their comparison with overall observed counts is not a predictive check at that single profile. The sampler does not test proportional odds; middle-category probabilities need not rise as a predictor increases.</p>`;
  else if (analysis === 'hierarchical')
    html = `<p>log(MonthlyIncomeᵢg) ~ Normal(μ + u_g, σ²); u_g ~ Normal(0, τ²). Groups share a common within-group residual variance, and group deviations are assumed exchangeable. There are no employee covariates in this model.</p><p>Independent priors: μ ~ N(log(5000), ${wide ? '4' : '2'}²); σ² ~ Inverse-Gamma(shape 2, scale ${wide ? '4' : '1'}); τ² ~ Inverse-Gamma(shape 2, scale ${wide ? '1' : '.25'}). The inverse-gamma density for a variance v is proportional to v<sup>−3</sup> exp(−scale/v).</p><p>Each blocked-Gibbs sweep draws μ after marginalizing group effects given the variances, then draws u_g conditional on μ, followed by the two inverse-gamma variance conditionals. Warmup sweeps are discarded; this sampler needs no proposal tuning.</p><p><strong>μ describes a typical group</strong>, not an employee-weighted company mean. Natural group incomes exp(μ + u_g) are geometric means and modeled individual conditional medians, not arithmetic means. Partial pooling depends on group sizes and σ/τ; it draws estimates toward the typical-group baseline. σ is within-group and τ between-group SD on the log scale. Natural incomes are reported as posterior medians and intervals by presentation choice. This model has independent Normal/variance priors; its full posterior is not Normal–Inverse-Gamma.</p><p>With few groups, the between-group variance can depend strongly on its prior. Compare both prior settings. Differences do not establish causes or pay equity.</p>`;
  else
    html = `<p>log(MonthlyIncomeᵢ) ~ Normal(Xᵢβ, σ²). ${analysis === 'compare' ? 'X = [1, group B indicator]. The two groups share a common residual variance; β₀ is group A’s log geometric mean.' : 'The intercept is log geometric income at the reference profile: included-row mean continuous predictors and Overtime = No when selected.'}</p><p>Normal–Inverse-Gamma prior: σ² ~ Inverse-Gamma(shape 2, scale ${wide ? '4' : '1'}), with density proportional to (σ²)<sup>−3</sup> exp(−${wide ? '4' : '1'}/σ²). β | σ² ~ Normal(m₀, σ² V₀); m₀ = [log(5000), 0, …], V₀ = diag(${wide ? '16, 4, …' : '4, 1, …'}). These fixed priors do not use the observed income outcomes.</p><p>We draw σ² from its exact inverse-gamma posterior, then β conditional on that draw. No warmup is needed. Exponentiated log means are geometric means, not arithmetic means. We show their medians and quantiles: exponentiated coefficients under this prior have no finite posterior means.</p>`;
  html +=
    '<p>The outcome distribution, conditional independence and model structure are assumptions. Neither diagnostics nor narrow intervals establish model adequacy or causation. No posterior predictive or model-adequacy check is implemented. Parameter credible intervals are not individual prediction intervals.</p><p><a href="https://bayesian-thinking.andrewmarritt.ch/chapters/' +
    (analysis === 'proportion'
      ? '05-posteriors-priors-credible-intervals.html'
      : analysis === 'logistic'
        ? '09-logistic-regression.html'
        : analysis === 'compare'
          ? '07-groups-and-categories.html'
          : analysis === 'ordinal'
            ? '18-likert-survey-analysis.html'
            : analysis === 'hierarchical'
              ? '08-multilevel-models.html'
              : '06-bayesian-regression.html') +
    '" target="_blank" rel="noreferrer">Read the related book chapter ↗</a></p>';
  $('model-explanation').innerHTML = html;
  $('warmup').disabled = !usesWarmup(analysis);
  $('sampler-help').textContent =
    analysis === 'hierarchical'
      ? 'Live blocked Gibbs: warmup sweeps are discarded; no proposal tuning. Only retained sweeps enter results.'
      : usesWarmup(analysis)
        ? 'Live MCMC: warmup tunes the step size and is discarded. Only retained draws enter results.'
        : 'Exact posterior draws: warmup is unnecessary and disabled. Every generated draw is retained.';
}
function readInputs() {
  return {
    ...config(),
    warmup: $('warmup').value,
    draws: $('draws').value,
    seed: $('seed').value,
    threshold: $('threshold').value,
  };
}

function applyInputs(inputs) {
  $('model-form').reset();
  for (const id of ['group-by', 'group-a', 'group-b']) $(id).replaceChildren();
  $('threshold').value = inputs?.threshold ?? '15';
  if (inputs) {
    for (const id of ['department', 'prior', 'warmup', 'draws', 'seed']) $(id).value = inputs[id];
    if (inputs.outcome) $('ordinal-outcome').value = inputs.outcome;
    if (inputs.predictors) {
      for (const box of document.querySelectorAll('input[name=predictor]')) {
        box.checked = inputs.predictors.includes(box.value);
      }
    }
  }
  updateGroups();
  if (inputs?.groupBy) {
    $('group-by').value = inputs.groupBy;
    updateGroups();
    if (analysis === 'compare') {
      $('group-a').value = inputs.groupA;
      $('group-b').value = inputs.groupB;
    }
  }
  refreshExplanation();
  if (rows.length) refreshScope();
}

function showFit(fit, restored = false) {
  result = fit.result;
  $('progress-area').hidden = true;
  $('empty-guide').hidden = true;
  $('results').hidden = false;
  $('cancel-button').hidden = true;
  $('run-button').disabled = false;
  $('export-button').disabled = false;
  const { draws, warmup } = result.settings;
  const warmupNote = warmup
    ? `${count(warmup)} warmup ${analysis === 'hierarchical' ? 'sweeps' : 'iterations'} per chain discarded.`
    : analysis === 'hierarchical' ? 'No warmup sweeps requested.'
      : usesWarmup(analysis) ? 'No warmup requested. MALA used its initial step size.' : 'Exact posterior sampling. No warmup needed.';
  setState('completed', restored ? 'Last run restored' : 'Posterior sampling complete',
    `${count(4 * draws)} retained draws across four independently seeded streams. ${warmupNote}`);
  renderResult(fit.parameter);
}

$('restore-run').addEventListener('click', () => {
  const example = examples.get(analysis);
  if (!example.fit || worker) return;
  example.draft = null;
  applyInputs(example.fit.inputs);
  showFit(example.fit, true);
});

function selectAnalysis(type, focus = false) {
  if (type === analysis) return;
  const previous = examples.get(analysis);
  if (rows.length) previous.draft = result ? null : readInputs();
  previous.open = panels.map(panel => panel.open);
  invalidate();
  analysis = type;
  const example = examples.get(type);
  const restore = example.fit && !example.draft;
  panels.forEach((panel, i) => { panel.open = example.open?.[i] ?? false; });
  expand(!restore);
  if (rows.length && !restore) setState('ready', 'Ready to fit', 'Select Run model to sample the posterior.');
  for (const tab of document.querySelectorAll('[role=tab]')) {
    const selected = tab.dataset.type === type;
    tab.setAttribute('aria-selected', selected);
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focus) tab.focus();
  }
  $('analysis-panel').setAttribute('aria-labelledby', `tab-${type}`);
  $('analysis-title').textContent = copy[type][0];
  $('analysis-description').textContent = copy[type][1];
  $('group-controls').hidden = !['proportion', 'compare', 'hierarchical'].includes(type);
  $('group-pair').hidden = type !== 'compare';
  $('predictor-controls').hidden = !['linear', 'logistic', 'ordinal'].includes(type);
  $('ordinal-controls').hidden = type !== 'ordinal';
  $('group-controls').querySelector('label').textContent =
    type === 'compare'
      ? 'Compare groups defined by'
      : type === 'hierarchical'
        ? 'Partially pool across'
        : 'Estimate separately by';
  applyInputs(example.draft ?? example.fit?.inputs);
  if (restore) showFit(example.fit, true);
}
for (const tab of document.querySelectorAll('[role=tab]')) {
  tab.addEventListener('click', () => selectAnalysis(tab.dataset.type));
  tab.addEventListener('keydown', (event) => {
    const tabs = [...document.querySelectorAll('[role=tab]')],
      index = tabs.indexOf(tab);
    let target;
    if (event.key === 'ArrowRight') target = tabs[(index + 1) % tabs.length];
    if (event.key === 'ArrowLeft') target = tabs[(index + tabs.length - 1) % tabs.length];
    if (event.key === 'Home') target = tabs[0];
    if (event.key === 'End') target = tabs.at(-1);
    if (target) {
      event.preventDefault();
      selectAnalysis(target.dataset.type, true);
    }
  });
}
$('model-form').addEventListener('input', (event) => {
  invalidate();
  if (['group-by', 'department'].includes(event.target.id)) updateGroups();
  if (rows.length) refreshScope();
  if (event.target.id === 'prior') refreshExplanation();
});
$('cancel-button').addEventListener('click', () => {
  if (!worker) return;
  invalidate();
  setState(
    'cancelled',
    'Sampling cancelled',
    'No results from the cancelled run were retained. Change settings or sample again.',
  );
});
$('model-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!rows.length) return;
  invalidate();
  const requestConfig = config();
  let requestSettings;
  try {
    if (
      ['draws', 'seed'].some((id) => $(id).value.trim() === '') ||
      (usesWarmup(analysis) && $('warmup').value.trim() === '')
    )
      throw new Error('Enter a value for every active sampling setting.');
    requestSettings = validateSettings(settings());
    buildModel(rows, requestConfig);
  } catch (error) {
    $('empty-guide').hidden = true;
    setState('error', 'Check your selection', error.message);
    for (const id of ['warmup', 'draws', 'seed']) {
      if (!$(id).disabled && (!$(id).value || !$(id).validity.valid)) {
        document.querySelector('.settings').open = true;
        $(id).focus();
        break;
      }
    }
    return;
  }
  const id = ++generation;
  $('empty-guide').hidden = true;
  $('progress-area').hidden = false;
  $('fit-progress').value = 0;
  $('progress-label').textContent = 'Starting four sampling streams';
  $('progress-detail').textContent = 'Preparing the model on a separate browser thread.';
  $('run-button').disabled = true;
  $('cancel-button').hidden = false;
  $('chain-progress').innerHTML = Array.from(
    { length: 4 },
    (_, c) => `<div id="chain-${c + 1}"><strong>Chain ${c + 1}</strong><span>Waiting</span></div>`,
  ).join('');
  setState(
    'sampling',
    'Sampling in your browser',
    'Switching examples or selecting Cancel stops this run. Your last completed result stays available.',
  );
  if (!initialRun && narrow.matches) $('cancel-button').scrollIntoView({ block: 'start' });
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.id !== generation) return;
      if (data.type === 'started')
        $('progress-detail').textContent = `${data.sampler} · ${data.n.toLocaleString()} employees.`;
      if (data.type === 'progress') {
        const p = data.progress;
        $('fit-progress').value = (p.completed / p.total) * 100;
        $('progress-label').textContent =
          `Chain ${p.chain} of 4 · ${p.phase === 'warmup' ? 'discarded warmup' : 'retained sampling'} · ${p.iteration.toLocaleString()} / ${p.phaseTotal.toLocaleString()}`;
        for (let c = 1; c <= 4; c++) {
          const node = $(`chain-${c}`);
          node.classList.toggle('active', c === p.chain);
          node.querySelector('span').textContent =
            c < p.chain ? 'Complete' : c === p.chain ? `${p.phase}: ${p.iteration.toLocaleString()}` : 'Waiting';
        }
      }
      if (data.type === 'error') finishError(data.message);
      if (data.type === 'result') {
        worker.terminate();
        worker = null;
        const example = examples.get(analysis);
        example.fit = { result: data.result, inputs: readInputs() };
        example.draft = null;
        showFit(example.fit);
      }
    };
    worker.onerror = (error) => {
      if (id === generation)
        finishError(error.message || 'The browser worker could not start. Serve this app over HTTP and try again.');
    };
    worker.postMessage({ id, rows, config: requestConfig, settings: requestSettings });
  } catch (error) {
    finishError(error.message);
  }
});
function finishError(message) {
  generation++;
  if (worker) worker.terminate();
  worker = null;
  result = null;
  $('progress-area').hidden = true;
  $('results').hidden = true;
  $('empty-guide').hidden = false;
  $('cancel-button').hidden = true;
  $('run-button').disabled = false;
  $('export-button').disabled = true;
  setState('error', 'The fit could not complete', `${message} Review the inputs and try again.`);
}
function isPercent(p) {
  return p.unit === 'probability' || p.family === 'icc';
}
function axisLabel(p) {
  return p.family === 'icc'
    ? 'Between-group share (%)'
    : p.unit === 'probability'
      ? 'Probability (%)'
      : p.family === 'ratio'
        ? ['logistic', 'ordinal'].includes(analysis)
          ? 'Odds ratio'
          : 'Income multiplier'
        : p.unit.split(';')[0];
}
function formatted(value, p) {
  return isPercent(p) ? `${number(value * 100)}%` : number(value);
}
const intervalText = (p, inner = false) =>
  `${formatted(inner ? p.low50 : p.low, p)}–${formatted(inner ? p.high50 : p.high, p)}`;
function renderResult(parameter) {
  const { config: c, settings: s } = result;
  $('worked-example').hidden = c.type !== 'proportion';
  const context = [c.department === 'All' ? 'All departments' : c.department, count(result.n) + ' employees'];
  if (c.groupBy && c.groupBy !== 'Overall') context.push('By ' + human(c.groupBy).toLowerCase());
  if (c.outcome) context.push($('ordinal-outcome').selectedOptions[0].text);
  if (c.type === 'compare')
    context.push(result.observed.groups.map((g) => `${human(g.label)} (n = ${count(g.n)})`).join(' vs '));
  if (c.type === 'logistic') context.push(`${count(result.observed.events)} marked Yes`);
  context.push(
    c.type === 'proportion'
      ? `Beta(${result.prior.alpha}, ${result.prior.beta}) prior`
      : c.prior === 'wide'
        ? 'Wider prior'
        : 'Default prior',
  );
  $('result-context').textContent = context.join(' · ');
  $('sampling-info').innerHTML =
    `${result.warnings.length ? 'Review the flagged parameters below.' : '<strong>All sampling checks within thresholds.</strong>'} ${escape($('state-message').textContent)} Seed ${s.seed}. Passing the checks does not establish model fit.`;
  $('model-notes').parentElement.hidden = !result.modelNotes?.length;
  $('model-notes').innerHTML = (result.modelNotes || []).map((note) => `<p>${escape(human(note))}</p>`).join('');
  const banner = $('diagnostic-banner');
  banner.classList.toggle('warning', Boolean(result.warnings.length));
  banner.textContent = result.warnings.length
    ? `Sampling warning · ${result.warnings.length} of ${result.summary.length} parameters flagged. Treat estimates as provisional. Check the diagnostics below and try more draws.`
    : '';
  $('parameter-choice').hidden = result.parameters.length === 1;
  $('threshold-panel').hidden = c.type !== 'proportion';
  const selector = $('parameter-select');
  selector.replaceChildren(
    ...result.parameters.map((p) => {
      const name = human(p.label)
        .replace('Between-group share of log-income variance', 'Between-group share')
        .replace('Typical-group geometric income baseline', 'Typical group income')
        .replace('Typical-group log income baseline', 'Typical group log income')
        .replace('Attrition probability at reference profile', 'Profile probability')
        .replace('Geometric mean at reference profile', 'Profile geometric mean')
        .replace(' at reference profile', '')
        .replace(' odds ratio above a cutoff', ' odds ratio')
        .replace(' income multiplier', ' multiplier');
      return new Option(name, p.id);
    }),
  );
  selector.value =
    result.config.type === 'compare'
      ? 'ratio'
      : ['linear', 'logistic', 'ordinal'].includes(result.config.type)
        ? `multiplier_${result.scales[0].field}`
        : result.config.type === 'hierarchical'
          ? 'icc'
          : result.parameters[0].id;
  if (parameter) selector.value = parameter;
  $('summary-body').innerHTML = result.summary
    .map(
      (p) =>
        `<tr><th scope="row">${escape(human(p.label))}<small>${escape(p.family === 'icc' ? 'percent of modeled log-income variance' : p.unit === 'probability' ? 'percent' : p.unit)}${p.null == null ? '' : ` · reference ${number(p.null)}`}</small></th><td>${formatted(p.median, p)}</td><td>${intervalText(p, true)}</td><td>${intervalText(p)}</td><td>${p.probabilityAboveNull == null ? '—' : `${number(p.probabilityAboveNull * 100)}%`}</td><td class="${p.rhat == null || p.rhat > 1.01 ? 'warn' : ''}">${p.rhat == null ? 'Undefined' : number(p.rhat)}</td><td class="${p.ess == null || p.ess < 400 ? 'warn' : ''}">${p.ess == null ? 'Undefined' : number(p.ess)}</td></tr>`,
    )
    .join('');
  $('scaling-details').innerHTML = result.scales.length
    ? `<p><strong>Reference profile:</strong> continuous predictors at their included-row means; Overtime = No when selected. Slopes hold the other selected predictors fixed.</p>${result.scales.map((s) => `<p>${escape(human(s.field))}: ${s.binary ? 'No = 0; Yes = 1.' : `mean ${number(s.mean)}, sample SD ${number(s.sd)}. A coefficient describes ${escape(s.change)}.`}</p>`).join('')}`
    : '';
  renderOverview();
  renderParameter();
}
$('parameter-select').addEventListener('change', () => {
  if (!result) return;
  examples.get(analysis).fit.parameter = $('parameter-select').value;
  renderParameter();
});
function renderParameter() {
  if (!result) return;
  const index = result.parameters.findIndex((p) => p.id === $('parameter-select').value),
    p = result.summary[index],
    vals = result.chains.flatMap((c) => c.map((d) => d[index]));
  const type = result.config.type,
    scale = result.scales.find((s) => p.id === `beta_${s.field}` || p.id === `multiplier_${s.field}`);
  const label = escape(human(p.label));
  const title =
    type === 'proportion'
      ? result.config.groupBy === 'Overall'
        ? 'attrition probability'
        : `attrition probability · ${label}`
      : label;
  const unit = isPercent(p) || p.family === 'ratio' ? '' : ' ' + escape(p.unit.split(';')[0]);
  const contrast = scale
    ? `<p>${escape(human(scale.field))} · ${escape(scale.change)}${result.scales.length > 1 ? ', with other predictors held fixed' : ''}.</p>`
    : '';
  const observed =
    type === 'proportion'
      ? `<p><b>${count(p.events)} of ${count(p.n)}</b> records show attrition (${number((100 * p.events) / p.n)}% observed).</p>`
      : '';
  $('readout').innerHTML =
    `${observed}${contrast}<p><strong>${formatted(p.median, p)}${p.family === 'ratio' ? '×' : ''}</strong>${unit} · posterior median for ${title}</p>
    <p>95% credible interval <b>${intervalText(p)}</b> · 50% interval <b>${intervalText(p, true)}</b></p>`;
  $('hist-title').textContent =
    type === 'proportion'
      ? 'Which attrition probabilities fit the data and prior?'
      : 'Posterior distribution · ' + human(p.label);
  let interpretation = '';
  let meaning = '';
  if (type === 'proportion') {
    const { alpha, beta } = result.prior;
    const no = p.n - p.events;
    $('worked-example').innerHTML = `<h3>From prior to posterior</h3>
      <p><b>Prior</b> · Beta(${alpha}, ${beta})${alpha === 1 ? ' gives equal weight to equal ranges of probability.' : ' puts more weight near 0% and 100%.'}</p>
      <p><b>Data</b> · ${result.parameters.length > 1 ? label + ' · ' : ''}${count(p.events)} Yes and ${count(no)} No.</p>
      <p><b>Posterior</b> · Add the counts to the prior parameters to get Beta(${alpha + p.events}, ${beta + no}).</p>`;
    meaning = `<strong>Reading the interval.</strong> Given the model, prior and data, there is about a 95% probability that the underlying proportion lies between ${formatted(p.low, p)} and ${formatted(p.high, p)}. The observation period is unknown, so this is not an annual rate.`;
    meaning +=
      result.parameters.length > 1
        ? ' Each group has an independent prior. Interval overlap alone cannot tell you the probability that one group exceeds another.'
        : ' Try grouping by department and compare the interval widths.';
    updateThreshold();
  }
  if (type === 'compare') {
    const a = escape(human(result.config.groupA)),
      b = escape(human(result.config.groupB));
    if (p.id === 'ratio')
      meaning = `This is ${b} / ${a}: a multiplier of geometric monthly income, with ${a} as the reference. A value above 1.00 favors ${b}. The model assumes a common residual variance and does not adjust for employee characteristics.`;
    else if (p.id === 'beta_group')
      meaning = `This is log geometric income in ${b} minus that in ${a}; exponentiating the coefficient gives the ${b} / ${a} income ratio. This is an unadjusted group comparison.`;
    else if (p.id === 'intercept')
      meaning = `The intercept is the log geometric monthly income for group A (${a}). Exponentiating gives that group's geometric mean, also the modeled individual conditional median, not its arithmetic mean.`;
    else if (p.family === 'income')
      meaning =
        'This is the group geometric monthly income, also the modeled individual conditional median, not its arithmetic mean. The group comparison has no employee covariate adjustment.';
  }
  if (['linear', 'logistic'].includes(type) && p.id === 'intercept')
    meaning =
      type === 'linear'
        ? 'This is log geometric monthly income at the reference profile: included-row mean continuous predictors and Overtime = No when selected. Exponentiating gives geometric income, also the modeled individual conditional median.'
        : 'This is log odds of Attrition = Yes at the reference profile: included-row mean continuous predictors and Overtime = No when selected. Applying the logistic function gives its fitted probability.';
  if (p.id === 'geomean_profile')
    meaning =
      'This is geometric monthly income at the reference profile, also the modeled individual conditional median. It is not an arithmetic mean or a population average.';
  if (p.id === 'p_profile')
    meaning =
      'This is the fitted probability of Attrition = Yes at the reference profile, not an operationally validated forecast or a population average. No attrition observation window is documented.';
  if (scale) {
    const change = escape(scale.change),
      multiplier = p.family === 'ratio';
    meaning =
      type === 'linear'
        ? `For ${change}, holding the other selected predictors fixed, this is ${multiplier ? 'the multiplier of geometric monthly income (also the modeled individual conditional median)' : 'the change in log geometric monthly income; exp(β) is the income multiplier'}. It is a conditional association.`
        : type === 'ordinal'
          ? `For ${change}, holding the other selected predictors fixed, this is ${multiplier ? 'the multiplier of the odds of being above any cutoff' : 'the change in log odds of being above any cutoff'}. A positive slope or multiplier above 1.00 favors higher responses; middle-category probabilities need not increase. Proportional odds assumes the same slope at all cutoffs and is not tested by this sampler.`
          : `For ${change}, holding the other selected predictors fixed, this is ${multiplier ? 'the multiplier of the odds of Attrition = Yes' : 'the change in log odds of Attrition = Yes; exp(β) is the odds ratio'}. An odds ratio does not multiply probability or risk.`;
  }
  if (type === 'ordinal') {
    if (p.family === 'threshold')
      meaning = `Threshold c${p.cutoff} is logit P(Y ≤ ${p.cutoff} | X = 0): the cumulative log odds through category ${p.cutoff} at the reference profile. The ordered model has no separate intercept. This is a cutoff location, not a predictor effect.`;
    if (p.family === 'log_gap')
      meaning =
        'This sampled log gap keeps adjacent thresholds ordered: exponentiating it gives a positive threshold difference. It is an ordering parameter, not a slope or a response-category probability.';
    if (p.family === 'category_probability')
      meaning = `This is the fitted probability of category ${p.category} (${escape(p.categoryLabel)}) at included-row continuous means and Overtime = No when selected. It is not a population average or a posterior predictive check. Each draw's four probabilities sum to 100%; their separate medians need not.`;
  }
  if (type === 'hierarchical') {
    if (p.id === 'mu')
      meaning =
        'μ is the log-income baseline for a typical group; exp(μ) is its geometric income. It is not an employee-weighted company mean. This group-only model has no employee covariate adjustment.';
    else if (p.family === 'group_deviation')
      meaning =
        'u_g is this group’s log-income deviation from the typical-group baseline. exp(u_g) is its income ratio to that baseline. Partial pooling depends on group size and both the within-group σ and between-group τ.';
    else if (p.family === 'hierarchical_location')
      meaning =
        'μ + u_g is this group’s log geometric monthly income. Exponentiating gives its geometric income, also the modeled individual conditional median. This group-only model has no employee covariate adjustment.';
    else if (p.family === 'hierarchical_income')
      meaning =
        'exp(μ + u_g) is this group’s geometric monthly income, also the modeled individual conditional median, not its arithmetic mean. Partial pooling draws estimates toward the typical-group baseline; group size and σ/τ determine its strength. This model has no employee covariate adjustment.';
    else if (p.family === 'typical_income')
      meaning =
        'exp(μ) is the geometric income baseline of a typical group, not an employee-weighted company average or an arithmetic mean.';
    else if (p.id === 'tau')
      meaning =
        'τ is the between-group standard deviation of log-income locations. With few groups its estimate can depend strongly on the prior; compare both prior settings.';
    else if (p.id === 'sigma')
      meaning =
        'σ is the common within-group standard deviation of individual log income around μ + u_g. The model assumes the same residual variance in every group; diagnostics do not check this assumption.';
  }
  if (p.id === 'sigma' && ['linear', 'compare'].includes(type))
    meaning =
      'σ is the residual standard deviation on the log-income scale, assumed common across included employees. It describes conditional outcome spread; its credible interval describes uncertainty in σ.';
  if (p.id === 'icc')
    meaning =
      'This is the modeled share of log-income variance between groups: τ² / (τ² + σ²). It describes variation under this group-only model, not a causal contribution or employee covariate adjustment.';
  if (type === 'logistic' && scale && p.family === 'ratio') {
    const slopeIndex = result.parameters.findIndex((v) => v.id === 'beta_' + scale.field);
    const changed = result.chains
      .flatMap((chain) => chain.map((d) => 1 / (1 + Math.exp(-(d[0] + d[slopeIndex])))))
      .sort((a, b) => a - b);
    const base = result.summary.find((v) => v.id === 'p_profile');
    meaning += ` At the reference profile the median fitted probability is ${formatted(base.median, base)}. For the same profile ${scale.binary ? 'with overtime' : `with ${escape(human(scale.field))} one SD higher`}, it is ${formatted(quantile(changed, 0.5), base)}. These are associations, without a defined time window.`;
  }
  if (meaning) interpretation += `<p>${meaning}</p>`;
  if (p.probabilityAboveNull != null)
    interpretation += `<p>${count(Math.round(vals.length * p.probabilityAboveNull))} of ${count(vals.length)} draws (${number(100 * p.probabilityAboveNull)}%) are above ${number(p.null)}${p.null === 1 ? ', the no-change reference for a multiplier' : p.family === 'group_deviation' ? ', zero log-income deviation from the typical-group baseline' : ', the no-change reference for this slope'}. This fraction estimates a posterior probability. A finite sample cannot establish certainty.</p>`;
  if (result.warnings.length)
    interpretation +=
      '<p><strong>Sampling warning:</strong> inspect the diagnostics before interpreting this estimate.</p>';
  $('interpretation').innerHTML = interpretation;
  const bounds = histogram(vals, p);
  intervals(p, bounds);
  trace(
    result.chains.map((c) => c.map((d) => d[index])),
    p,
  );
}
function thresholdQuery() {
  const index = $('parameter-select').selectedIndex;
  const threshold = $('threshold').valueAsNumber / 100;
  const total = result.settings.draws * result.settings.chains;
  const above = result.chains.reduce((n, chain) => n + chain.filter((d) => d[index] > threshold).length, 0);
  return { parameter: result.parameters[index].id, threshold, above, total, fractionAbove: above / total };
}
function updateThreshold() {
  if (result?.config.type !== 'proportion') return;
  const threshold = $('threshold').valueAsNumber;
  const valid = Number.isFinite(threshold) && threshold >= 0 && threshold <= 100;
  $('threshold').setAttribute('aria-invalid', String(!valid));
  if (!valid) {
    $('answer').textContent = 'Enter a percentage from 0 to 100.';
    return;
  }
  const { above, total } = thresholdQuery();
  const boundary = (above === total || above === 0) && threshold > 0 && threshold < 100;
  $('answer').innerHTML =
    `<strong>${number((100 * above) / total)}%</strong> of posterior draws (${count(above)} of ${count(total)}) exceed this threshold. ${boundary ? 'A finite sample cannot establish certainty.' : 'This estimates a probability about the model parameter, not the share of employees who left.'}`;
}
$('threshold').addEventListener('input', () => {
  if (result?.config.type !== 'proportion') return;
  examples.get(analysis).fit.inputs.threshold = $('threshold').value;
  updateThreshold();
});
const svg = (w, h, title, content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escape(title)}"><title>${escape(title)}</title>${content}</svg>`;
const tickFormat = (v, p) => formatted(v, p);
function intervalMarks(p, y, x) {
  return `<g class="interval-marks" data-parameter="${escape(p.id)}"><line x1="${x(p.low)}" x2="${x(p.high)}" y1="${y}" y2="${y}" class="chart-range chart-range-95"/><line x1="${x(p.low50)}" x2="${x(p.high50)}" y1="${y}" y2="${y}" class="chart-range chart-range-50"/><circle cx="${x(p.median)}" cy="${y}" r="${Math.max(3.5, Math.min(5.5, (x(p.high) - x(p.low)) / 5))}" class="chart-dot"/></g>`;
}
function poolingPlot(shown, w) {
  // Desktop uses separate columns for labels, estimates and the numerical summary.
  // Narrow rows put all text above the marks, with a separator between groups.
  const stacked = w < 640;
  const row = stacked ? 98 : 58;
  const top = stacked ? 6 : 36;
  const bottom = top + row * shown.length;
  const left = stacked ? 30 : 211;
  const right = w - (stacked ? 30 : 188);
  const [lo, hi] = plotRange(shown.flatMap(p => [p.low, p.high, p.observedGeomean]), shown[0]);
  const x = value => left + ((value - lo) / (hi - lo)) * (right - left);
  const group = result.config.groupBy === 'Department' ? 'Department' : 'Job role';
  const unit = 'Geometric income per month';
  let content = stacked ? '' : `
    <text class="chart-label" x="3" y="22">${group}</text>
    <text class="chart-label" x="${(left + right) / 2}" y="22" text-anchor="middle">${unit}</text>
    <text class="chart-label" x="${w - 3}" y="22" text-anchor="end">Median and 95% interval</text>`;

  const ticks = niceTicks(lo, hi, Math.max(3, Math.floor((right - left) / 66)));
  const grid = (y1, y2) => ticks.map(t =>
    `<line class="chart-gridline" x1="${x(t)}" x2="${x(t)}" y1="${y1}" y2="${y2}"/>`
  ).join('');
  if (!stacked) content += grid(top, bottom);
  for (const [i, p] of shown.entries()) {
    const start = top + i * row;
    const y = start + (stacked ? 79 : 36);
    const ox = x(p.observedGeomean);
    content += `<line class="chart-gridline" x1="0" x2="${w}" y1="${start}" y2="${start}"/>`;
    if (stacked) {
      content += `<text class="chart-label" x="3" y="${start + 21}">${escape(p.group)}</text>
        <text x="${w - 3}" y="${start + 21}" text-anchor="end">n = ${count(p.n)}</text>
        <text x="3" y="${start + 44}">${number(p.median)}  (95%: ${intervalText(p)})</text>`;
      content += grid(y - 23, y + 10);
    } else {
      content += `<text class="chart-label" x="3" y="${start + 22}">${escape(p.group)}</text>
        <text x="3" y="${start + 44}">n = ${count(p.n)}</text>
        <text class="chart-label" x="${w - 3}" y="${start + 22}" text-anchor="end">${number(p.median)}</text>
        <text x="${w - 3}" y="${start + 44}" text-anchor="end">${intervalText(p)}</text>`;
    }
    content += `<path d="M${ox},${y - 19} l5,5 l-5,5 l-5,-5 Z" class="chart-unpooled"/>`;
    content += intervalMarks(p, y, x);
  }
  content += `<line class="chart-gridline" x1="0" x2="${w}" y1="${bottom}" y2="${bottom}"/>`;
  content += ticks.map(t => `<text class="chart-axis" x="${x(t)}" y="${bottom + 21}" text-anchor="middle">${count(t)}</text>`).join('');
  const h = bottom + (stacked ? 54 : 31);
  if (stacked) content += axisTitle(w, h, unit);
  return { h, content };
}

function categoryPlot(shown, w) {
  const row = w < 590 ? 80 : 60;
  const h = shown.length * row + 76, left = 42, right = w - 42, bottom = h - 57;
  const [lo, hi] = plotRange(shown.flatMap(p => [p.low, p.high]), shown[0]);
  const x = value => left + ((value - lo) / (hi - lo)) * (right - left);
  let content = '';
  for (const [i, p] of shown.entries()) {
    const y = (i + 1) * row - 12;
    const values = `${formatted(p.median, p)}  (95%: ${intervalText(p)})`;
    content += `<text x="3" y="${i * row + 19}" class="chart-label">${p.category} · ${escape(p.categoryLabel)}</text>`;
    content += `<text x="${w < 590 ? 0 : w - 1}" y="${y - 27}" text-anchor="${w < 590 ? 'start' : 'end'}">${values}</text>`;
    content += intervalMarks(p, y, x);
  }
  content += xAxis(lo, hi, left, right, bottom, shown[0]) + axisTitle(w, h, 'Category probability (%)');
  return { h, content };
}

function renderOverview() {
  const ordinal = result.config.type === 'ordinal', hierarchy = result.config.type === 'hierarchical';
  $('model-overview').hidden = !ordinal && !hierarchy;
  $('pool-key').hidden = !hierarchy;
  if (!ordinal && !hierarchy) return;
  const shown = result.summary.filter(p => p.family === (ordinal ? 'category_probability' : 'hierarchical_income'));
  if (hierarchy) shown.sort((a, b) => b.median - a.median);
  const w = $('overview-chart').clientWidth;
  const { h, content } = ordinal ? categoryPlot(shown, w) : poolingPlot(shown, w);
  $('overview-title').textContent = ordinal
    ? 'Which categories are plausible at the reference profile?'
    : 'Group income, with and without partial pooling';
  $('overview-chart').innerHTML = svg(
    w,
    h,
    `${ordinal ? 'Reference-profile category probabilities' : 'Group geometric income on a shared scale'}. Thin lines: 95%; thick lines: 50% equal-tailed credible intervals; dots: medians. ${shown.map((p) => `${ordinal ? `category ${p.category} ${p.categoryLabel}` : p.group}: posterior median ${formatted(p.median, p)}; 50% interval ${intervalText(p, true)}; 95% interval ${intervalText(p)}${hierarchy ? `; observed geometric mean ${number(p.observedGeomean)}; n ${p.n}` : ''}`).join('; ')}`,
    content,
  );
  const key = 'Dots mark posterior medians. Thick lines show 50% credible intervals and thin lines show 95%. ';
  $('overview-note').textContent =
    ordinal
      ? key + 'Profile: included-row continuous means and Overtime = No when selected. Every posterior probability vector sums to 100%; separate medians need not. Observed counts describe all included rows and are not a predictive check at this profile.'
      : 'Each row compares the observed geometric mean with the pooled estimate. Smaller groups generally move more toward the typical group. The lines show central 50% and 95% credible intervals for the pooled geometric mean. Interval overlap alone cannot establish differences between groups.';
  $('overview-table').innerHTML = ordinal
    ? `<table><caption>Reference-profile estimates and separate observed data context</caption><thead><tr><th scope="col">Ordered category</th><th scope="col">Observed count</th><th scope="col">Profile median</th><th scope="col">50% interval</th><th scope="col">95% interval</th></tr></thead><tbody>${shown.map((p) => `<tr><th scope="row">${p.category} · ${escape(p.categoryLabel)}</th><td>${result.observed.categories.find((c) => c.category === p.category).n}</td><td>${formatted(p.median, p)}</td><td>${intervalText(p, true)}</td><td>${intervalText(p)}</td></tr>`).join('')}</tbody></table>`
    : `<table><caption>Income units/month · observed geometric means and pooled posterior summaries</caption><thead><tr><th scope="col">Group</th><th scope="col">Employees</th><th scope="col">Observed</th><th scope="col">Pooled median</th><th scope="col">50% interval</th><th scope="col">95% interval</th></tr></thead><tbody>${shown.map((p) => `<tr><th scope="row">${escape(p.group)}</th><td>${p.n}</td><td>${number(p.observedGeomean)}</td><td>${formatted(p.median, p)}</td><td>${intervalText(p, true)}</td><td>${intervalText(p)}</td></tr>`).join('')}</tbody></table>`;
}
function domain(values, extra = []) {
  let lo = Infinity,
    hi = -Infinity;
  for (const v of [...values, ...extra])
    if (Number.isFinite(v)) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  if (lo === Infinity) return [0, 1];
  const span = hi - lo || Math.abs(lo) * 0.1 || 1;
  return [lo - span * 0.06, hi + span * 0.06];
}
// Round tick values (1, 2 or 5 × 10^k) inside the data domain, so axes read as numbers rather than arbitrary fractions.
function niceTicks(lo, hi, target) {
  const raw = (hi - lo) / Math.max(target, 1),
    power = 10 ** Math.floor(Math.log10(raw)),
    f = raw / power,
    step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * power,
    ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step)
    ticks.push(Number((Math.round(v / step) * step).toPrecision(12)));
  return ticks;
}
function xAxis(lo, hi, left, right, y, p) {
  const scale = (v) => left + ((v - lo) / (hi - lo)) * (right - left);
  const minSpacing = Math.max(62, 9 * Math.max(tickFormat(lo, p).length, tickFormat(hi, p).length) + 10);
  const candidates = niceTicks(lo, hi, Math.min(9, Math.max(2, (right - left) / minSpacing)));
  // A single interior tick cannot communicate the scale on a narrow phone.
  if (candidates.length < 2) candidates.splice(0, candidates.length, lo, hi);
  let previous = -Infinity;
  return candidates
    .map((v) => {
      const x = scale(v);
      if (candidates.length > 2 && x - previous < minSpacing - 10) return '';
      previous = x;
      return `<line x1="${x}" x2="${x}" y1="${y}" y2="${y + 4}" class="chart-gridline"/><text x="${x}" y="${y + 24}" text-anchor="middle" class="chart-axis">${tickFormat(v, p)}</text>`;
    })
    .join('');
}
function axisTitle(w, h, label) {
  return `<text x="${w / 2}" y="${h - 6}" text-anchor="middle" class="chart-label">${escape(label)}</text>`;
}
function plotRange(values, p) {
  let [lo, hi] = domain(values);
  if (isPercent(p)) return [Math.max(0, lo), Math.min(1, hi)];
  if (['income', 'hierarchical_income', 'typical_income', 'ratio', 'sigma', 'tau'].includes(p.family))
    lo = Math.max(0, lo);
  return [lo, hi];
}
const familyOf = (p) =>
  p.id === 'intercept' ? 'intercept' : p.family || (p.unit === 'probability' ? 'probability' : p.unit.split(';')[0]);
function histogram(values, p) {
  const w = $('histogram').clientWidth,
    left = 54,
    right = w - 42,
    bottom = w < 500 ? 162 : 202,
    top = 32;
  const shown = result.summary.filter((s) => familyOf(s) === familyOf(p));
  // Share an axis when the interval summarizes this histogram alone.
  const joint = shown.length === 1 && (p.null == null || (p.null >= p.low && p.null <= p.high));
  const [lo, hi] = plotRange(values, p);
  const x = (v) => left + ((v - lo) / (hi - lo)) * (right - left);
  const bins = Array(32).fill(0);
  values.forEach((v) => {
    if (Number.isFinite(v)) bins[Math.min(31, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * 32)))]++;
  });
  const max = Math.max(...bins, 1),
    y = (v) => bottom - (v / max) * (bottom - top),
    bw = (right - left) / bins.length;
  let content = [0, Math.round(max / 2), max]
    .map(
      (v) =>
        `<line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" class="chart-gridline"/><text x="${left - 7}" y="${y(v) + 4}" text-anchor="end" class="chart-axis">${count(v)}</text>`,
    )
    .join('');
  content += bins
    .map(
      (n, i) =>
        `<rect x="${left + i * bw + 0.5}" y="${y(n)}" width="${bw - 1}" height="${bottom - y(n)}" class="chart-bar"/>`,
    )
    .join('');
  for (const style of ['halo', 'chart-median'])
    content += `<line x1="${x(p.median)}" x2="${x(p.median)}" y1="${top - 4}" y2="${bottom}" class="${style}"/>`;
  content += '<text x="3" y="16" class="chart-axis">Retained draws per bin</text>';
  const h = bottom + (joint ? 8 : 55);
  if (!joint) content += xAxis(lo, hi, left, right, bottom, p) + axisTitle(w, h, axisLabel(p));
  $('histogram').innerHTML = svg(
    w,
    h,
    `${p.label}: histogram of ${count(values.length)} retained draws. Median ${formatted(p.median, p)}, 95% interval ${intervalText(p)}.`,
    content,
  );
  return { lo, hi, left, right, joint, shown };
}
function intervals(p, bounds) {
  const { joint, shown, left, right } = bounds;
  const w = $('interval-chart').clientWidth;
  const [lo, hi] = joint
    ? [bounds.lo, bounds.hi]
    : plotRange(
        shown.flatMap((s) => [s.low, s.high, ...(s.null == null ? [] : [s.null])]),
        p,
      );
  const x = (v) => left + ((v - lo) / (hi - lo)) * (right - left);
  let content = '';
  let y = joint ? 16 : 12;
  for (const s of shown) {
    if (!joint) {
      const label = human(s.label).replace(' geometric mean', '').replace(' at reference profile', '');
      const short =
        s.family === 'ratio' && s.id.startsWith('multiplier_')
          ? human(s.id.slice(11))
          : s.group || (s.category ? `${s.category} · ${s.categoryLabel}` : label);
      y += 14;
      content += `<text class="chart-label" x="3" y="${y}">${escape(short)}</text>`;
      if (w > 520)
        content += `<text class="chart-label" x="${w - 1}" y="${y}" text-anchor="end">${formatted(s.median, s)}</text>`;
      y += 19;
    }
    if (s.null != null)
      content += `<line x1="${x(s.null)}" x2="${x(s.null)}" y1="${y - 13}" y2="${y + 13}" class="chart-reference"/>`;
    content += intervalMarks(s, y, x);
    y += 17;
  }
  const h = y + 57;
  content += xAxis(lo, hi, left, right, y, p) + axisTitle(w, h, axisLabel(p));
  $('interval-chart').innerHTML = svg(
    w,
    h,
    `Shared-scale medians, 50% and 95% equal-tailed credible intervals. ${shown.map((s) => `${s.label}: median ${formatted(s.median, s)}, 50% interval ${intervalText(s, true)}, 95% interval ${intervalText(s)}`).join('. ')}`,
    content,
  );
  $('interval-note').textContent =
    `The thick line spans the middle 50% of draws and the thin line spans the middle 95%.${p.null == null ? '' : ' Dashed interval marker at ' + number(p.null) + ' indicates no difference.'}${joint ? '' : ' The interval plot has its own scale.'}`;
}
function trace(chains, p) {
  const w = $('trace-chart').clientWidth,
    h = 240,
    left = 78,
    right = w - 26,
    top = 39,
    bottom = 187,
    [lo, hi] = plotRange(chains.flat(), p),
    n = chains[0].length,
    x = (i) => left + (i / Math.max(n - 1, 1)) * (right - left),
    y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  let content = niceTicks(lo, hi, 3)
    .map((v) => {
      return `<line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" class="chart-gridline"/><text x="${left - 8}" y="${y(v) + 4}" text-anchor="end" class="chart-axis">${tickFormat(v, p)}</text>`;
    })
    .join('');
  const dashes = ['', '7 3', '2 3', '9 3 2 3'];
  content += `<g class="trace-lines">${chains
    .map((c, k) => {
      const stride = Math.max(1, Math.floor(c.length / 650)),
        points = c
          .map((v, i) => (i % stride === 0 || i === c.length - 1 ? `${x(i).toFixed(1)},${y(v).toFixed(1)}` : null))
          .filter(Boolean)
          .join(' ');
      return `<polyline points="${points}" fill="none" stroke="var(--chain${k + 1})" stroke-width="1" stroke-dasharray="${dashes[k]}" opacity=".75"/>`;
    })
    .join('')}</g>`;
  content += (w < 430 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1])
    .map(
      (f) =>
        `<text x="${x(f * (n - 1))}" y="${bottom + 20}" text-anchor="middle" class="chart-axis">${Math.round(1 + f * (n - 1)).toLocaleString()}</text>`,
    )
    .join('');
  content +=
    `<text x="3" y="18" class="chart-label">${escape(axisLabel(p))}</text>` +
    axisTitle(w, h, 'Retained iteration per chain');
  document.querySelector('.trace-figure figcaption').textContent = 'Do the chains agree? · ' + human(p.label);
  $('trace-chart').innerHTML = svg(
    w,
    h,
    `${p.label}: trace of four labeled chains. ${n} retained iterations per chain, no warmup displayed.`,
    content,
  );
}
$('export-button').addEventListener('click', () => {
  if (!result || worker) return;
  const { chains, ...numerical } = result;
  if (result.config.type === 'proportion' && $('threshold').getAttribute('aria-invalid') === 'false') {
    numerical.thresholdQuery = thresholdQuery();
  }
  const output = {
    title: 'Bayes in your browser',
    exportedAt: new Date().toISOString(),
    source: {
      dataset: 'IBM HR Analytics Employee Attrition & Performance',
      fictional: true,
      url: 'https://www.kaggle.com/datasets/pavansubhasht/ibm-hr-analytics-attrition-dataset',
      totalBundledRows: rows.length,
      timeWindow: 'No documented attrition observation window',
      incomeUnits: 'unspecified income units/month',
      license: 'Open Database License 1.0 and Database Contents License 1.0',
    },
    caveats: [
      'Educational cross-sectional demonstration; associations do not establish causation.',
      'Parameter intervals, not individual prediction intervals.',
      ...(['compare', 'linear'].includes(result.config.type)
        ? ['Income natural-scale summaries use medians; exponentiated NIG coefficients have undefined posterior means.']
        : result.config.type === 'hierarchical'
          ? [
              'Natural income summaries use medians by presentation choice. The independent-prior hierarchical posterior is not Normal–Inverse-Gamma.',
            ]
          : []),
      'Diagnostics do not establish convergence or model adequacy.',
      ...(result.modelNotes || []),
    ],
    rawDrawsIncluded: false,
    ...numerical,
  };
  const blob = new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' }),
    url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = `bayes-${result.config.type}-seed-${result.settings.seed}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (result) {
      renderOverview();
      renderParameter();
    }
  }, 100);
});
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('theme-toggle').setAttribute('aria-pressed', theme === 'dark');
  $('theme-toggle').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
}
try {
  applyTheme(localStorage.getItem('bayes-theme') === 'dark' ? 'dark' : 'light');
} catch {
  applyTheme('light');
}
$('theme-toggle').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(theme);
  try {
    localStorage.setItem('bayes-theme', theme);
  } catch {
    /* Private storage must not prevent analysis. */
  }
});
refreshExplanation();
try {
  const response = await fetch(new URL('./data/ibm-hr-attrition.json', import.meta.url));
  if (!response.ok) throw new Error(`Data request returned HTTP ${response.status}.`);
  rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error('The bundled dataset is empty.');
  const events = rows.filter((r) => r.Attrition === 'Yes').length;
  $('dataset-badge').textContent = `${rows.length.toLocaleString()} fictional employees · ${events} attrition records`;
  updateGroups();
  invalidate();
  refreshScope();
  if (generation === 1 && analysis === 'proportion') {
    if (narrow.matches) expand(false);
    $('model-form').requestSubmit();
  }
  initialRun = false;
} catch (error) {
  $('dataset-badge').textContent = 'Dataset unavailable';
  setState('error', 'The data could not load', `${error.message} Serve the app over HTTP and reload to retry.`);
  $('empty-guide').hidden = true;
}
