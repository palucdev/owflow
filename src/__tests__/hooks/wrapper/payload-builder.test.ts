import { describe, expect, test } from 'bun:test';
import { buildStdinPayload, eventTypeFrom, sessionDeletedSessionID, sessionIDFrom, toOutputRecord } from '../../../hooks/wrapper/payload-builder.js';
import { HookEventName, HostEventName } from '../../../types/hook-types.js';

const NULL_VALUE: null = JSON.parse('null');

describe('payload-builder (stdin payload composition)', () => {
  test('buildStdinPayload serializes circular context references without throwing', () => {
    const circularObject: Record<string, unknown> = { name: 'circular-test' };
    circularObject.self = circularObject;
    const raw = buildStdinPayload({ event: HookEventName.ToolExecuteBefore, input: circularObject, output: {}, sessionID: 'ses_circ' });
    expect(() => JSON.parse(raw)).not.toThrow();
    const parsed = JSON.parse(raw);
    expect(parsed.context.self.self).toBe('[Circular]');
  });

  test('buildStdinPayload omits the session block when no sessionID is provided', () => {
    const raw = buildStdinPayload({ event: HookEventName.ToolExecuteBefore, input: { tool: 'bash' } });
    expect(JSON.parse(raw)).toEqual({
      event: 'tool.execute.before',
      context: { tool: 'bash' },
    });
  });
});

describe('payload-builder (owflow attempt context)', () => {
  test('buildStdinPayload injects the owflow block with attempt, maxAttempts, and lastHint', () => {
    const raw = buildStdinPayload({
      event: HookEventName.ToolExecuteBefore,
      input: {},
      sessionID: 'ses_attempt',
      owflow: { attempt: 2, maxAttempts: 3, lastHint: 'Fix the config' },
    });
    const parsed = JSON.parse(raw);
    expect(parsed.owflow).toEqual({ attempt: 2, maxAttempts: 3, lastHint: 'Fix the config' });
  });

  test('buildStdinPayload omits lastHint when absent and the whole owflow block when not provided', () => {
    const withContext = JSON.parse(buildStdinPayload({ event: HookEventName.ToolExecuteBefore, input: {}, owflow: { attempt: 1, maxAttempts: 3 } }));
    expect(withContext.owflow).toEqual({ attempt: 1, maxAttempts: 3 });
    expect('lastHint' in withContext.owflow).toBe(false);

    const bare = JSON.parse(buildStdinPayload({ event: HookEventName.ToolExecuteBefore, input: {} }));
    expect('owflow' in bare).toBe(false);
  });

  test('toOutputRecord narrows record outputs and rejects everything else', () => {
    const record = { output: 'text' };
    expect(toOutputRecord(record)).toBe(record);
    expect(toOutputRecord('nope')).toBeUndefined();
    expect(toOutputRecord(undefined)).toBeUndefined();
    expect(toOutputRecord(['array'])).toBeUndefined();
    expect(toOutputRecord(JSON.parse('null'))).toBeUndefined();
  });
});

describe('payload-builder (option and envelope resolution)', () => {
  test('sessionIDFrom resolves the first available session identifier across envelopes', () => {
    expect(sessionIDFrom({ sessionID: 'ses_direct' })).toBe('ses_direct');
    expect(sessionIDFrom({ event: { type: HostEventName.SessionIdle, properties: { sessionID: 'ses_props' } } })).toBe('ses_props');
    expect(sessionIDFrom({ event: { type: HostEventName.SessionIdle, properties: { part: { sessionID: 'ses_part' } } } })).toBe('ses_part');
    expect(sessionIDFrom({ event: { type: HostEventName.SessionIdle, properties: { info: { sessionID: 'ses_info' } } } })).toBe('ses_info');
    expect(sessionIDFrom({ tool: 'bash' })).toBeUndefined();
    expect(sessionIDFrom(undefined)).toBeUndefined();
    expect(sessionIDFrom('ses_string')).toBeUndefined();
  });

  test('eventTypeFrom extracts the host event type from the envelope', () => {
    expect(eventTypeFrom({ event: { type: HostEventName.SessionIdle } })).toBe(HostEventName.SessionIdle);
    expect(eventTypeFrom({ event: 'not-an-envelope' })).toBeUndefined();
    expect(eventTypeFrom({})).toBeUndefined();
    expect(eventTypeFrom(NULL_VALUE)).toBeUndefined();
  });
});

describe('payload-builder (session.deleted extractor)', () => {
  test('sessionDeletedSessionID resolves the deleted session from properties.info.id', () => {
    const envelope = { event: { type: HostEventName.SessionDeleted, properties: { info: { id: 'ses_del_1' } } } };
    expect(sessionDeletedSessionID(envelope)).toBe('ses_del_1');
  });

  test('sessionDeletedSessionID falls back to properties.info.sessionID and prefers info.id', () => {
    const fallback = { event: { type: HostEventName.SessionDeleted, properties: { info: { sessionID: 'ses_fallback' } } } };
    expect(sessionDeletedSessionID(fallback)).toBe('ses_fallback');
    const both = { event: { type: HostEventName.SessionDeleted, properties: { info: { id: 'ses_primary', sessionID: 'ses_secondary' } } } };
    expect(sessionDeletedSessionID(both)).toBe('ses_primary');
  });

  test('sessionDeletedSessionID returns undefined for other events, malformed envelopes, and plain tool payloads', () => {
    const otherEvent = { event: { type: HostEventName.SessionIdle, properties: { info: { id: 'ses_other' } } } };
    expect(sessionDeletedSessionID(otherEvent)).toBeUndefined();
    expect(sessionDeletedSessionID({ event: { type: HostEventName.SessionDeleted } })).toBeUndefined();
    expect(sessionDeletedSessionID({ event: { type: HostEventName.SessionDeleted, properties: {} } })).toBeUndefined();
    expect(sessionDeletedSessionID({ event: { type: HostEventName.SessionDeleted, properties: { info: { id: '' } } } })).toBeUndefined();
    expect(sessionDeletedSessionID({})).toBeUndefined();
    expect(sessionDeletedSessionID(NULL_VALUE)).toBeUndefined();
    expect(sessionDeletedSessionID(undefined)).toBeUndefined();
    expect(sessionDeletedSessionID({ tool: 'bash', sessionID: 'ses_tool' })).toBeUndefined();
  });

  test('sessionIDFrom stays unchanged and cannot resolve the session.deleted info.id envelope', () => {
    const deletedEnvelope = { event: { type: HostEventName.SessionDeleted, properties: { info: { id: 'ses_only_id' } } } };
    expect(sessionIDFrom(deletedEnvelope)).toBeUndefined();
    expect(sessionIDFrom({ event: { type: HostEventName.SessionDeleted, properties: { info: { sessionID: 'ses_info' } } } })).toBe('ses_info');
  });
});
