import { randomUUID } from 'node:crypto';
import { readJsonFile, writeJsonFile } from './json-store.mjs';

export const MAX_CABINS = 8;
export const PROVIDERS = ['copilot', 'claude', 'librechat'];
export const COST_TIERS = ['low', 'medium', 'high'];
const COLORS = ['#5b91c9', '#6e9b86', '#d58973', '#d2a84f', '#8b83bd', '#c77d9a', '#547c91', '#8b9873'];
const FILE = 'cabins.json';

function inputError(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function defaultCabin(index) {
  return {
    id: `cabin-${randomUUID().slice(0, 8)}`,
    name: `Cabin ${index + 1}`,
    index,
    color: COLORS[index % COLORS.length],
    provider: 'copilot',
    chiefModel: null,
    maxCost: 'high',
    mcpServers: [],
    skillIds: [],
    autoApproveReadOnlyMcp: false,
    autoMode: false,
    allowShell: false,
    chiefMode: 'delegate',
    workspace: { mode: 'none', path: null },
  };
}

function cleanText(value, field, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw inputError(`${field} must be 1-${max} characters.`);
  return value.trim();
}

export function normalizeCabinPatch(patch, existing) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw inputError('A cabin settings object is required.');
  const next = structuredClone(existing);
  if (patch.name !== undefined) next.name = cleanText(patch.name, 'Name', 40);
  if (patch.provider !== undefined) {
    if (!PROVIDERS.includes(patch.provider)) throw inputError('Unsupported provider.');
    next.provider = patch.provider;
  }
  if (patch.chiefModel !== undefined) {
    next.chiefModel = patch.chiefModel === null ? null : cleanText(patch.chiefModel, 'Chief model', 120);
  }
  if (patch.maxCost !== undefined) {
    if (!COST_TIERS.includes(patch.maxCost)) throw inputError('Maximum model cost must be low, medium or high.');
    next.maxCost = patch.maxCost;
  }
  if (patch.mcpServers !== undefined) {
    if (!Array.isArray(patch.mcpServers) || patch.mcpServers.length > 30
      || patch.mcpServers.some((name) => typeof name !== 'string' || !name || name.length > 120)) {
      throw inputError('MCP servers must be a list of up to 30 server names.');
    }
    next.mcpServers = [...new Set(patch.mcpServers)];
  }
  if (patch.skillIds !== undefined) {
    if (!Array.isArray(patch.skillIds) || patch.skillIds.length > 10
      || patch.skillIds.some((id) => typeof id !== 'string' || !/^skill-[a-f0-9-]+$/.test(id))) {
      throw inputError('Skills must be a list of up to 10 skill IDs.');
    }
    next.skillIds = [...new Set(patch.skillIds)];
  }
  if (patch.autoApproveReadOnlyMcp !== undefined) {
    if (typeof patch.autoApproveReadOnlyMcp !== 'boolean') throw inputError('Read-only approval must be true or false.');
    next.autoApproveReadOnlyMcp = patch.autoApproveReadOnlyMcp;
  }
  if (patch.autoMode !== undefined) {
    if (typeof patch.autoMode !== 'boolean') throw inputError('Auto mode must be true or false.');
    next.autoMode = patch.autoMode;
  }
  if (patch.chiefMode !== undefined) {
    if (!['delegate', 'hands-on'].includes(patch.chiefMode)) throw inputError('Chief mode must be delegate or hands-on.');
    next.chiefMode = patch.chiefMode;
  }
  if (patch.allowShell !== undefined) {
    if (typeof patch.allowShell !== 'boolean') throw inputError('Command access must be true or false.');
    next.allowShell = patch.allowShell;
  }
  if (patch.workspace !== undefined) {
    const workspace = patch.workspace;
    if (!workspace || typeof workspace !== 'object' || !['none', 'local', 'gitlab'].includes(workspace.mode)) {
      throw inputError('Workspace mode must be none, local or gitlab.');
    }
    if (workspace.mode === 'local') {
      const paths = workspace.paths === undefined ? [workspace.path] : workspace.paths;
      if (!Array.isArray(paths) || paths.length < 1 || paths.length > 10) throw inputError('Choose between 1 and 10 workspace folders.');
      const cleaned = paths.map((path) => cleanText(path, 'Workspace folder', 1024));
      if (workspace.gitlab !== undefined && typeof workspace.gitlab !== 'boolean') throw inputError('GitLab selection must be true or false.');
      next.workspace = { mode: 'local', path: cleaned[0], paths: cleaned, gitlab: workspace.gitlab === true };
    } else {
      next.workspace = { mode: workspace.mode, path: null };
    }
  }
  return next;
}

export class CabinStore {
  static async open() {
    const store = new CabinStore();
    const saved = await readJsonFile(FILE, { version: 1, cabins: [] });
    if (saved.version !== 1 || !Array.isArray(saved.cabins)) throw new Error('Cabin data has an unsupported format.');
    store.cabins = saved.cabins;
    store.skills = saved.skills || [];
    store.defaultChiefModel = saved.defaultChiefModel || null;
    store.sessionCommands = saved.sessionCommands === true;
    if (!store.cabins.length) {
      store.cabins = [defaultCabin(0)];
      store.cabins[0].chiefModel = store.defaultChiefModel;
      await store.#save();
    }
    return store;
  }

  constructor() {
    this.cabins = [];
    this.skills = [];
    this.defaultChiefModel = null;
    this.sessionCommands = false;
    this.queue = Promise.resolve();
  }

  #save() {
    const snapshot = structuredClone({ version: 1, cabins: this.cabins, skills: this.skills, defaultChiefModel: this.defaultChiefModel, sessionCommands: this.sessionCommands });
    this.queue = this.queue.then(() => writeJsonFile(FILE, snapshot));
    return this.queue;
  }

  list() {
    return structuredClone(this.cabins);
  }

  get(id) {
    const cabin = this.cabins.find((entry) => entry.id === id);
    return cabin ? structuredClone(cabin) : null;
  }

  async add() {
    if (this.cabins.length >= MAX_CABINS) throw inputError(`The office has room for ${MAX_CABINS} cabins.`);
    const used = new Set(this.cabins.map((cabin) => cabin.index));
    let index = 0;
    while (used.has(index)) index += 1;
    const cabin = defaultCabin(index);
    cabin.chiefModel = this.defaultChiefModel;
    this.cabins.push(cabin);
    await this.#save();
    return structuredClone(cabin);
  }

  async update(id, patch, validate = async (cabin) => cabin) {
    const position = this.cabins.findIndex((entry) => entry.id === id);
    if (position < 0) {
      const error = new Error('Cabin not found.');
      error.status = 404;
      throw error;
    }
    const next = await validate(normalizeCabinPatch(patch, this.cabins[position]));
    this.resolveSkills(next.skillIds || []);
    this.cabins[position] = next;
    await this.#save();
    return structuredClone(next);
  }

  async remove(id) {
    const position = this.cabins.findIndex((entry) => entry.id === id);
    if (position < 0) {
      const error = new Error('Cabin not found.');
      error.status = 404;
      throw error;
    }
    this.cabins.splice(position, 1);
    await this.#save();
  }

  getDefaultChiefModel() {
    return this.defaultChiefModel;
  }

  async setDefaultChiefModel(model) {
    this.defaultChiefModel = model === null ? null : cleanText(model, 'Default Chief model', 120);
    await this.#save();
    return this.defaultChiefModel;
  }

  // Whether follow-ups sent to Android Studio / VS Code / CLI sessions may run commands. Each command still asks.
  getSessionCommands() {
    return this.sessionCommands === true;
  }

  async setSessionCommands(enabled) {
    if (typeof enabled !== 'boolean') throw inputError('Choose on or off for session commands.');
    this.sessionCommands = enabled;
    await this.#save();
    return this.sessionCommands;
  }

  listSkills() {
    return structuredClone(this.skills);
  }

  resolveSkills(ids) {
    const skills = ids.map((id) => {
      const skill = this.skills.find((entry) => entry.id === id);
      if (!skill) throw inputError(`Skill ${id} was not found. Update the cabin settings.`);
      return skill;
    });
    if (skills.reduce((total, skill) => total + skill.content.length, 0) > 60000) {
      throw inputError('The selected skills exceed the 60,000 character cabin limit.');
    }
    return structuredClone(skills);
  }

  async saveSkill(id, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw inputError('A skill is required.');
    const name = cleanText(input.name, 'Skill name', 100);
    cleanText(input.content, 'Skill content', 20000);
    const content = input.content;
    const position = id ? this.skills.findIndex((entry) => entry.id === id) : -1;
    if (id && position < 0) { const error = new Error('Skill not found.'); error.status = 404; throw error; }
    if (!id && this.skills.length >= 100) throw inputError('The library can hold up to 100 skills.');
    const skill = { id: id || `skill-${randomUUID()}`, name, content };
    if (id) {
      const original = this.skills[position];
      this.skills[position] = skill;
      try {
        for (const cabin of this.cabins) this.resolveSkills(cabin.skillIds || []);
      } catch (error) {
        this.skills[position] = original;
        throw error;
      }
    } else this.skills.push(skill);
    await this.#save();
    return structuredClone(skill);
  }

  async removeSkill(id) {
    const index = this.skills.findIndex((entry) => entry.id === id);
    if (index < 0) { const error = new Error('Skill not found.'); error.status = 404; throw error; }
    const used = this.cabins.filter((cabin) => (cabin.skillIds || []).includes(id));
    if (used.length) { const error = new Error(`Remove this skill from these cabins first: ${used.map((cabin) => cabin.name).join(', ')}.`); error.status = 409; throw error; }
    this.skills.splice(index, 1);
    await this.#save();
  }
}
