import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBet360SectionHtml } from './bet360Prediction';

test('parseBet360SectionHtml keeps exact target date cards, rejects stale/wrong dates, and deduplicates normalized teams', () => {
  const html = `
    <div class="fp-tab-panel" data-tab="today">
      <div class="fp-card fp-rw2" data-fpx-date="2026-12-13" data-fpx-time="16:00">
        <div class="rw2-league"><span>Premier League</span></div>
        <div class="rw2-team-name">FC Arsenal</div>
        <div class="rw2-team-name">Chelsea FC</div>
        <div class="rw2-pred-value">Home Win</div>
        <div class="rw2-odds-label"><strong>1.72</strong></div>
      </div>
      <div class="fp-card fp-rw2" data-fpx-date="2026-12-13" data-fpx-time="16:00">
        <div class="rw2-league"><span>Premier League</span></div>
        <div class="rw2-team-name">Arsenal</div>
        <div class="rw2-team-name">Chelsea</div>
        <div class="rw2-pred-value">1</div>
        <div class="rw2-odds-label"><strong>1.70</strong></div>
      </div>
      <div class="fp-card fp-rw2" data-fpx-date="2026-12-12" data-fpx-time="20:00">
        <div class="rw2-league"><span>La Liga</span></div>
        <div class="rw2-team-name">Real Madrid</div>
        <div class="rw2-team-name">Sevilla</div>
        <div class="rw2-pred-value">Home Win</div>
        <div class="rw2-odds-label"><strong>1.45</strong></div>
      </div>
    </div>
    <div class="fp-tab-panel" data-tab="tomorrow">
      <div class="fp-card fp-rw2" data-fpx-date="2026-12-14" data-fpx-time="19:00">
        <div class="rw2-league"><span>Serie A</span></div>
        <div class="rw2-team-name">Inter</div>
        <div class="rw2-team-name">Roma</div>
        <div class="rw2-pred-value">Over 2.5 Goals</div>
        <div class="rw2-odds-label"><strong>1.85</strong></div>
      </div>
    </div>
  `;

  const result = parseBet360SectionHtml({
    html,
    sectionUrl: 'https://bet360prediction.com/',
    sectionName: 'Homepage Today Tips',
    sportHint: 'Football',
    dateKey: '2026-12-13',
    nowDateKey: '2026-12-13',
    nowMinutesLagos: 7 * 60,
    seenCardKeys: new Set<string>(),
  });

  assert.equal(result.rawCollected, 3);
  assert.equal(result.staleOrInvalidEntries, 1);
  assert.equal(result.duplicateEntries, 1);
  assert.equal(result.predictions.length, 2);
  assert.equal(result.predictions[0].homeTeam, 'FC Arsenal');
  assert.equal(result.predictions[0].isDuplicate, false);
  assert.equal(result.predictions[1].isDuplicate, true);
  assert.ok(result.predictions.every((p) => p.dateKey === '2026-12-13'));
});
