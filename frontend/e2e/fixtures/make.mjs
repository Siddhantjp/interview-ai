// Regenerates e2e/fixtures/resume.pdf (a small, valid text PDF). Run: node e2e/fixtures/make.mjs
import fs from 'node:fs';
import { makePdf } from '../../../backend/tests/helpers/makePdf.js';
const lines = ['E2E Candidate', 'e2e@example.com | 555-0100', 'Data Analyst at Acme (2022-2024)', 'Built SQL reports that cut manual work by 30 percent', 'Skills: SQL, Python', 'BSc Computer Science, State University, 2021'];
fs.writeFileSync(new URL('./resume.pdf', import.meta.url), makePdf(lines));
console.log('written');
