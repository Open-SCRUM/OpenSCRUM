import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { meetingOfPath, sectionOfPath } from './meeting-types.ts';

describe('meetingOfPath', () => {
  test("finds the meeting on each kind of meeting's own page", () => {
    assert.equal(meetingOfPath('/planning/3f2a'), 'planning');
    assert.equal(meetingOfPath('/refinement/3f2a'), 'refinement');
    assert.equal(meetingOfPath('/sprint-reviews/3f2a'), 'sprint-review');
    assert.equal(meetingOfPath('/retrospectives/3f2a'), 'retrospective');
    assert.equal(meetingOfPath('/health-checks/3f2a'), 'health-check');
    assert.equal(meetingOfPath('/standups/3f2a'), 'standup');
    assert.equal(meetingOfPath('/standups/3f2a/2026-11-23'), 'standup');
    assert.equal(meetingOfPath('/retrospectives/3f2a/'), 'retrospective');
  });

  test('is null on the lists of meetings and every other page', () => {
    for (const path of [
      '/',
      '/planning',
      '/refinement',
      '/sprint-reviews',
      '/retrospectives',
      '/health-checks',
      '/health-checks/history',
      '/standups',
      '/capacity',
      '/capacity/3f2a',
      '/settings',
      '/team/3f2a/settings',
      '/account',
    ])
      assert.equal(meetingOfPath(path), null, path);
  });
});

describe('sectionOfPath', () => {
  test('puts lists, meetings and their other pages in their section', () => {
    assert.equal(sectionOfPath('/planning'), 'planning');
    assert.equal(sectionOfPath('/planning/3f2a'), 'planning');
    assert.equal(sectionOfPath('/refinement'), 'refinement');
    assert.equal(sectionOfPath('/sprint-reviews'), 'sprint-review');
    assert.equal(sectionOfPath('/sprint-reviews/3f2a'), 'sprint-review');
    assert.equal(sectionOfPath('/health-checks/history'), 'health-check');
    assert.equal(sectionOfPath('/standups/3f2a/2026-11-23'), 'standup');
    assert.equal(sectionOfPath('/capacity/3f2a'), 'capacity');
  });

  test("is null on Home, the organisation's and the account's pages", () => {
    for (const path of ['/', '/team', '/settings', '/account', '/instance/operator'])
      assert.equal(sectionOfPath(path), null, path);
  });
});
