# Choose the first story

**Goal** Let a first-time listener play a relevant chapter with one action while keeping the overview and continuous mode available.
**Design** Reuse the planned topic, existing playback path, accessible chapter labels and progress. No extra inference request, new preference storage or automatic selection.

1. Test the planner schema and decode behaviour in tests/tour-planner.test.mjs before adding intent to server/tours/planner.mjs. Use notice, explain, past or null independently of angle. Preserve old records without inferring an unsupported question.
2. In scripts/ci-tours-smoke.cjs test the ready, selected and resumed states in both languages. In dist/tours-view.mjs show one eligible topic per direction, with exact titles. Reuse manual onTopic, suppress duplicates and unavailable options. Localize via dist/i18n.mjs and style via dist/styles.css.
3. Run npm run check, npm test and the mobile browser smoke. Review the diff, correct issues, check PR and main deployment.
4. Privately compare opening actions with the exact same 10 existing tour texts, including unchanged menus. Freeze the paired protocol before interviewing 21 synthetic main profiles then 9 new reserve profiles. Report menu coverage separately from interest and voluntary choices. Keep all data outside git.
