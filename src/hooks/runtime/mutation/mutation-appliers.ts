import type { MutableHookEvent } from '../../../types/hook-mutation-types.js';
import {
  appendNoticePart,
  assertAllowedKeys,
  assertPlainObject,
  assertString,
  assertStringRecord,
  ensureArray,
  ensureObject,
  failMutation,
  replaceArrayContents,
} from './mutation-field-checks.js';
import { isMutableHookEvent } from './mutation-notice.js';

interface ApplierInput {
  readonly output: Record<string, unknown>;
  readonly patch: Record<string, unknown>;
  readonly notice?: string;
}

export interface ApplyMutationInput {
  readonly event: string;
  readonly output: Record<string, unknown> | undefined;
  readonly patch: unknown;
  readonly notice?: string;
}

const CHAT_MESSAGE_FIELDS = ['agent', 'model', 'system', 'tools'] as const;
const CHAT_MODEL_FIELDS = ['providerID', 'modelID'] as const;
const CHAT_PARAMETER_FIELDS = ['temperature', 'topP', 'topK', 'maxOutputTokens'] as const;
const CHAT_PARAMS_ALLOWED_FIELDS: readonly string[] = [...CHAT_PARAMETER_FIELDS, 'options'];

const validateChatModel = (model: unknown): void => {
  if (model === undefined) return;
  const modelRecord = assertPlainObject(model, 'message.model');
  assertAllowedKeys(modelRecord, { allowed: CHAT_MODEL_FIELDS, label: 'message.model' });
  assertString(modelRecord.providerID, 'message.model.providerID');
  assertString(modelRecord.modelID, 'message.model.modelID');
};

const validateChatTools = (tools: unknown): void => {
  if (tools === undefined) return;
  const toolFlags = assertPlainObject(tools, 'message.tools');
  for (const [name, enabled] of Object.entries(toolFlags)) {
    if (typeof enabled !== 'boolean') failMutation(`"message.tools.${name}" must be a boolean`);
  }
};

const validateChatMessageFields = (message: Record<string, unknown>): void => {
  assertAllowedKeys(message, { allowed: CHAT_MESSAGE_FIELDS, label: 'message' });
  if (message.agent !== undefined) assertString(message.agent, 'message.agent');
  if (message.system !== undefined) assertString(message.system, 'message.system');
  validateChatModel(message.model);
  validateChatTools(message.tools);
};

const replacePartsContents = (output: Record<string, unknown>, parts: unknown): void => {
  if (!Array.isArray(parts)) failMutation('"parts" must be an array');
  const target = ensureArray(output.parts);
  replaceArrayContents(target, parts);
  output.parts = target;
};

const applyChatMessage = ({ output, patch, notice }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: ['message', 'parts'], label: 'chat.message mutation' });
  if (patch.message !== undefined) {
    const message = assertPlainObject(patch.message, 'message');
    validateChatMessageFields(message);
    const target = ensureObject(output.message);
    Object.assign(target, message);
    output.message = target;
  }
  if (patch.parts !== undefined) replacePartsContents(output, patch.parts);
  if (notice !== undefined) appendNoticePart(output, notice);
};

const assignChatParameterFields = (output: Record<string, unknown>, patch: Record<string, unknown>): void => {
  for (const field of CHAT_PARAMETER_FIELDS) {
    const value = patch[field];
    if (value === undefined) continue;
    if (value === null) {
      delete output[field];
      continue;
    }
    if (typeof value !== 'number') failMutation(`"${field}" must be a number or null`);
    output[field] = value;
  }
};

const mergeChatParameterOptions = (output: Record<string, unknown>, options: unknown): void => {
  if (options === undefined) return;
  const patchOptions = assertPlainObject(options, 'options');
  const target = ensureObject(output.options);
  Object.assign(target, patchOptions);
  output.options = target;
};

const applyChatParameters = ({ output, patch }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: CHAT_PARAMS_ALLOWED_FIELDS, label: 'chat.params mutation' });
  assignChatParameterFields(output, patch);
  mergeChatParameterOptions(output, patch.options);
};

const applyChatHeaders = ({ output, patch }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: ['headers'], label: 'chat.headers mutation' });
  if (patch.headers === undefined) return;
  const headers = assertStringRecord(patch.headers, 'headers');
  const target = ensureObject(output.headers);
  Object.assign(target, headers);
  output.headers = target;
};

const applyCommandExecuteBefore = ({ output, patch, notice }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: ['parts'], label: 'command.execute.before mutation' });
  if (patch.parts !== undefined) replacePartsContents(output, patch.parts);
  if (notice !== undefined) appendNoticePart(output, notice);
};

const applyToolDefinition = ({ output, patch }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: ['description', 'parameters'], label: 'tool.definition mutation' });
  if (patch.description !== undefined) output.description = assertString(patch.description, 'description');
  if (patch.parameters !== undefined) output.parameters = assertPlainObject(patch.parameters, 'parameters');
};

const applyToolExecuteBefore = ({ output, patch }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: ['args'], label: 'tool.execute.before mutation' });
  if (patch.args === undefined) return;
  const argumentsPatch = assertPlainObject(patch.args, 'args');
  const target = ensureObject(output.args);
  Object.assign(target, argumentsPatch);
  output.args = target;
};

const applyToolExecuteAfter = ({ output, patch }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: ['title', 'output', 'metadata'], label: 'tool.execute.after mutation' });
  if (patch.title !== undefined) output.title = assertString(patch.title, 'title');
  if (patch.output !== undefined) output.output = assertString(patch.output, 'output');
  if (patch.metadata === undefined) return;
  const metadata = assertPlainObject(patch.metadata, 'metadata');
  const target = ensureObject(output.metadata);
  Object.assign(target, metadata);
  output.metadata = target;
};

const applyShellEnvironment = ({ output, patch }: ApplierInput): void => {
  assertAllowedKeys(patch, { allowed: ['env'], label: 'shell.env mutation' });
  if (patch.env === undefined) return;
  const environment = assertStringRecord(patch.env, 'env');
  const target = ensureObject(output.env);
  Object.assign(target, environment);
  output.env = target;
};

const MUTATION_APPLIERS: Record<MutableHookEvent, (input: ApplierInput) => void> = {
  'chat.message': applyChatMessage,
  'chat.params': applyChatParameters,
  'chat.headers': applyChatHeaders,
  'command.execute.before': applyCommandExecuteBefore,
  'tool.definition': applyToolDefinition,
  'tool.execute.before': applyToolExecuteBefore,
  'tool.execute.after': applyToolExecuteAfter,
  'shell.env': applyShellEnvironment,
};

export const applyHookMutation = ({ event, output, patch, notice }: ApplyMutationInput): void => {
  if (!isMutableHookEvent(event)) failMutation(`event "${event}" does not support mutations`);
  if (!output || typeof output !== 'object') failMutation('mutation target output is missing');
  MUTATION_APPLIERS[event]({ output, patch: assertPlainObject(patch, 'mutate'), notice });
};
