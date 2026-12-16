/**
 * Live smoke for GoogleSheetsService: mints a real access token from .env and
 * resolves the target tab geometry (pass tab title as argv[2] or set
 * GOOGLE_SHEET_TAB). Reads only; run from the repo root after `npm test`
 * (which builds dist). Never prints secrets.
 */
import 'dotenv/config';
import { GoogleSheetsService } from '../dist/src/services/google-sheets.js';

const tabTitle = process.argv[2] ?? process.env.GOOGLE_SHEET_TAB;
const svc = new GoogleSheetsService({ tabTitle });
const meta = await svc.getTab();
console.log('OK workbookTitle =', meta.workbookTitle);
console.log('OK tab =', meta.title, '| sheetId =', meta.sheetId, '| grid =', meta.rowCount, 'x', meta.columnCount);
console.log('OK tokenCalls =', svc.tokenCalls, '(auth minted once, reused)');