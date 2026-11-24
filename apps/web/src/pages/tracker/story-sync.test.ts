import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { StorySync } from '@openscrum/shared';
import { createTargets, sendTarget, splitsToCreate, syncStatus } from './story-sync.ts';

const imported: StorySync = {
  source: 'jira',
  externalKey: 'WEB-12',
  externalUrl: 'https://example.atlassian.net/browse/WEB-12',
  unsent: [],
  sentAt: null,
  error: null,
  busy: false,
  canSend: true,
  targets: [{ provider: 'jira', destination: null }],
  splits: [],
};
const typedIn: StorySync = { ...imported, source: null, externalKey: null, externalUrl: null };

describe('syncStatus', () => {
  test('says a story with changes has not been sent', () => {
    assert.deepEqual(syncStatus({ ...imported, unsent: ['title', 'labels'] }), { kind: 'unsent' });
  });

  test('says when it was sent once nothing is waiting', () => {
    const at = '2026-11-24T10:00:00.000Z';
    assert.deepEqual(syncStatus({ ...imported, sentAt: at }), { kind: 'sent', at });
    assert.deepEqual(syncStatus(imported), { kind: 'none' });
  });

  test("puts the tracker's error before what is waiting", () => {
    const error = 'WEB-12 has changed in Jira since it was last read here: its title.';
    assert.deepEqual(syncStatus({ ...imported, unsent: ['title'], error }), { kind: 'error', message: error });
  });

  test('leaves out an error the person refreshed the story for', () => {
    const error = 'WEB-12 has changed in Jira since it was last read here.';
    assert.deepEqual(syncStatus({ ...imported, unsent: ['title'], error }, error), { kind: 'unsent' });
    assert.deepEqual(syncStatus({ ...imported, error: 'Something else.' }, error), {
      kind: 'error',
      message: 'Something else.',
    });
  });

  test('says it is sending while a send is under way', () => {
    assert.deepEqual(syncStatus({ ...imported, busy: true, error: 'Old.' }), { kind: 'busy' });
  });

  test('shows why creating a typed-in story failed, and nothing else for one', () => {
    assert.deepEqual(syncStatus(typedIn), { kind: 'none' });
    assert.deepEqual(syncStatus({ ...typedIn, error: 'Jira said no.' }), { kind: 'error', message: 'Jira said no.' });
  });
});

describe('sendTarget', () => {
  test("is the story's tracker when it can be written to and the viewer may send", () => {
    assert.equal(sendTarget(imported), 'jira');
  });

  test('is null for a viewer who may not send, such as someone other than the host', () => {
    assert.equal(sendTarget({ ...imported, canSend: false }), null);
  });

  test("is null when the story's tracker is connected without write access", () => {
    assert.equal(sendTarget({ ...imported, targets: [{ provider: 'linear', destination: null }] }), null);
    assert.equal(sendTarget({ ...imported, targets: [] }), null);
  });

  test('is null for a typed-in story', () => {
    assert.equal(sendTarget(typedIn), null);
  });
});

describe('createTargets', () => {
  test('lists the writable trackers for a typed-in story', () => {
    assert.deepEqual(createTargets(typedIn), typedIn.targets);
  });

  test('is empty for an imported story, or a viewer who may not create', () => {
    assert.deepEqual(createTargets(imported), []);
    assert.deepEqual(createTargets({ ...typedIn, canSend: false }), []);
  });
});

describe('splitsToCreate', () => {
  test('leaves out the stories that already have an issue', () => {
    const split = { source: null, externalKey: null, externalUrl: null, error: null, creating: false };
    const sync: StorySync = {
      ...imported,
      splits: [
        { ...split, title: 'Sign in', error: 'Jira said no.' },
        { ...split, title: 'Sign out', source: 'jira', externalKey: 'WEB-13', externalUrl: null },
      ],
    };
    // Reset password has never been tried, so the server has no record of it.
    assert.deepEqual(splitsToCreate(sync, ['Sign in', 'Sign out', 'Reset password']), [
      'Sign in',
      'Reset password',
    ]);
  });
});
