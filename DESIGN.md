# Design contract

## Reader and task

A People Analytics practitioner or curious non-programmer opens this educational site to ask a question about the fictional IBM workforce, choose an appropriate analysis, fit it locally, then inspect the estimate, uncertainty, and sampling diagnostics. Results can suggest further investigation; they are not intervention recommendations.

Start with an automatically fitted attrition example. Compare the observed fraction with the posterior median and interval, then ask how often the probability exceeds a chosen threshold. Other analyses start with observed data and a guide to the estimand. Choose the scope, run the model, inspect uncertainty and diagnostics, and export the results if useful.

Primary viewport: ordinary desktop browser; also support narrow screens and enlarged text through reflow. Light mode is the initial default; a deliberate theme choice persists locally. No account, backend, tracking, remote model API, or runtime CDN dependency is needed.

## Measures and interpretation

| Measure | Definition and scope | Unit / interpretation |
| --- | --- | --- |
| Employees | Number of included employee rows after department and analysis-specific group selection | Count; no missing-data replacement |
| Observed attrition proportion | Count of Attrition=Yes divided by included rows | Percent; no annual time window is documented |
| Posterior attrition proportion | Draws for the Bernoulli probability under the stated prior and included data | Percent; parameter uncertainty, not a forecast of individual outcomes |
| Group income comparison | Gaussian model of log(MonthlyIncome) in the two chosen groups | Exponentiated group means are geometric means; their ratio is not an arithmetic mean difference |
| Income regression | Gaussian model of log(MonthlyIncome), conditional on the chosen predictors | Exponentiated slope is a multiplier for the stated predictor change; no currency is assumed |
| Attrition regression | Bernoulli model with a logistic link | Coefficients are conditional log odds, odds ratios are not risk ratios; any displayed probabilities must state the predictor profile |
| Ordinal satisfaction model | Proportional-odds cumulative-logit model of four ordered response categories | Odds of being above a cutoff and category probabilities at an explicit reference profile; no equal spacing assumption |
| Hierarchical income | Normal log-income model with a shared distribution of group deviations | Typical-group baseline, partially pooled group geometric incomes, within/between SDs and share of modeled log-income variance |
| Posterior intervals | Empirical 25th/75th and 2.5th/97.5th quantiles of retained draws | Nested 50% and 95% equal-tailed credible intervals, conditional on model/prior/data |
| Attrition threshold | Fraction of retained draws for the selected group strictly above the chosen probability | Input in percent, JSON threshold and fraction in 0–1 units. The initial 15% is an editable teaching example. |
| Direction probability | Fraction of retained draws above the stated null (0 for a difference/log coefficient, 1 for a ratio) | Model-conditional posterior probability, not a p-value |
| Sampling diagnostics | Chain agreement and effective information after warmup | Warnings limit interpretation; a passing check does not establish model adequacy |

The dataset is a fictional cross-sectional demonstration. Each row is one employee. No join or aggregation changes the observational unit. Employee IDs, constants, and ordinal codes are excluded from continuous predictor choices. Missing, invalid, or insufficient inputs must produce an explicit state rather than a numerical zero.

## Visual decisions

- Use posterior histograms for distribution shape and aligned median dots with overlapping thin 95% and thick 50% equal-tailed interval lines for comparisons. Keep the median dot visually distinct in both themes. Both are computed from actual retained draws. A density-only display would make exact between-group comparisons harder.
- Use a trace view to reveal movement of the separate chains. Its vertical axis describes the selected parameter; its horizontal axis is retained iteration.
- For ordinal models, show the four reference-profile category probabilities with intervals. Use the source codebook category names. Observed counts remain separate data context rather than a predictive check at that profile. Each draw sums to 100%; separate medians need not. Explain cutoff locations, ordering log gaps and conditional odds above cutoffs separately. Proportional odds is an assumption, not a sampler-validated property.
- For hierarchical income, place posterior group medians/intervals beside hollow diamonds marking unpooled observed geometric means, with group sizes. Use a shared income scale; distinguish the typical-group baseline from an employee-weighted company average. Explain few-group prior sensitivity, group-size and σ/τ dependence of pooling, geometric means versus arithmetic means, and the lack of employee covariate adjustment. Sorting and interval overlap are not posterior pairwise contrasts.
- Use tables for precise lookup: parameter, estimate, interval and diagnostics, with human-readable units and two fixed decimal places across result values, scaling, coefficient change units and diagnostics. The pooling plot uses whole income units for the shared axis. Group names, counts and interval summaries stay outside the plotting area. Counts, seeds and iterations stay integers. Suppress display negative zero; retain full precision for calculations, draws, JSON exports and diagnostic thresholds. Explain that rounding can mask a warning boundary. The full IBM record table is not part of the primary analysis view.
- Keep comparable estimates on a common axis. Bars start at zero; intervals may use a narrower, explicitly labeled domain. Reference values are 0 for additive coefficients and 1 for multiplicative comparisons.
- Use the blog’s light theme with white paper, pale blue surfaces, petrol (#155D73) for fitted results and primary actions, slate (#587187) for context and rust (#AD491C) for contrast. The voluntary dark theme keeps these roles. Chain hues are reinforced with different dash patterns.
- Histograms count all retained draws in 32 bins. A dashed vertical line indicates the median. A single interval below the histogram can share its scale. Multiple intervals or an external reference get a separately labeled axis. The interval display gives exact quantile positions independent of bin edges. Probability domains stay within 0–100%.
- Use system type with tabular figures and a responsive layout. Keep the question and estimate prominent and reveal the full numerical tables on demand. On phones the initial form collapses so the first estimate is visible. The worked update moves below the chart.
- Render final marks and counts directly. Sampling progress reflects actual iterations.
- Prefer native semantic controls, visible focus, named SVG charts, accessible result text and tables. No essential information depends on hover or color.
- Use shared spacing, type and color tokens. Keep detailed mathematical material expandable so readers can complete the basic analysis without decoding sampler terminology.

## Interaction contract

Linear, logistic and ordinal models accept 1–5 distinct supported predictors (all five offered fields). Sampling defaults to 4,000 retained draws per chain. Scope and model settings determine the entire result. Changing a result-affecting control, including the ordinal outcome or hierarchical grouping, hides the previous result until it is restored with its original inputs. Each tab keeps its draft and one completed run in page memory. Only a successful fit replaces that run. Reset clears one tab. A reload clears all six. Results, explanatory text, charts, denominators, and exports must always refer to the same request. The worker's progress reports real iterations/sweeps. Cancel terminates the active fit; a cancelled or superseded fit cannot publish results. Warmup is visibly separate from retained sampling for the three MCMC models; exact conjugate draws need none.

After a selection change, show the current observations and instructions before fitting. Reset restores the active analysis defaults. The threshold is a query on the retained draws. Editing it leaves the fitted model intact. During fitting, preserve a responsive interface and expose cancellation. On errors, say what failed and provide a recovery path. Do not present placeholders or previous fits as current observations.

## Verification

Use independent analytic or numerical reference posteriors for numerical verification, real browser interactions for runtime behavior, and rendered inspection in light/dark and desktop/narrow layouts. Inspect labels, axes, interval meaning, consistency of exports and scope, keyboard focus and text reflow. These checks do not substitute for testing comprehension with representative human readers.
