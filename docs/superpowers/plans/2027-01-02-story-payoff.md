# Keeping the chapter promise

**Goal** Give the listener an answer worth retelling, within the supplied evidence.
**Architecture** Keep the existing bounded plan → segments → independent review → single repair pipeline, SQLite and player. Reuse plain summary and issue codes to avoid a wire migration.

1. Add tests/tour-story.test.mjs capturing actual planner and writer messages. Run node --test tests/tour-story.test.mjs red, then update server/guide-direction.mjs and server/tours/generator.mjs. Require listener question, supported answer and payoff in planning. Change an unsupported hook before writing. Vary observation, paradox, decisions, reconstruction and connections. Forward bounded topicSummary only for thematic review. Repeat tests green.
2. Add tests/tour-editor.test.mjs red. Extend server/sources/facts.mjs review for interest, answer, object link, retelling and inventions. Exercise the repair path and rejection after exhausted budget. Preserve overview behavior. Run node --test tests/tour-*.test.mjs and npm test. Review both changes before delivery.
3. Privately lock criteria before any interviews. Compare baseline and candidate through createTours and createTourPlayer with identical source snapshots on ten objects. Present overview and two consecutive chapters. Counterbalance order for 30 synthetic profiles. Validate Molva JSON, denominators and counterexamples. Keep all interviews outside version control.
4. In parallel prepare a private field protocol, data sheet and scoring check for audio with 24 volunteers. No recruiting or data collection in this cycle.
