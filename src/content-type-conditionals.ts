import { HttpClient } from './http-client.js';
import { GroupResource } from './resources/group-resource.js';
import { AUTH_LEVEL_MAP, AUTH_LEVEL_REVERSE, debugWarn, decodeHtmlEntities } from './utils.js';

/** User levels a conditional can require, ordered from least to most access. */
export const CONDITIONAL_USER_LEVELS = ['contributor', 'moderator', 'power-user', 'admin'] as const;

/** A user level accepted by `userAtLeast`. */
export type ConditionalUserLevel = (typeof CONDITIONAL_USER_LEVELS)[number];

/**
 * Shows elements depending on the value of another element. Set `element` and
 * exactly one rule. `contains` and `doesNotContain` take text for Plain Text and
 * HTML elements and a list item name for list elements. Every other element type
 * supports only `isEmpty` and `isNotEmpty`.
 */
export interface ElementTrigger {
  element: string;
  isEmpty?: true;
  isNotEmpty?: true;
  contains?: string;
  doesNotContain?: string;
}

/** Shows elements to members of a group, given by name or ID. */
export interface UserGroupTrigger {
  userInGroup: string | number;
}

/**
 * Shows elements to users at or above a level. A level stored on the instance
 * that this SDK doesn't recognise reads back as `unknown (<value>)`.
 */
export interface UserLevelTrigger {
  userAtLeast: ConditionalUserLevel | (string & {});
}

/** The condition part of a conditional. */
export type ConditionalTrigger = ElementTrigger | UserGroupTrigger | UserLevelTrigger;

/**
 * A conditional element rule: the elements in `show` are shown to editors when
 * the `if` condition holds. Several conditionals on a content type combine with OR.
 */
export interface ContentTypeConditional {
  if: ConditionalTrigger;
  show: string[];
}

/** A conditional as stored by Terminalfour. */
export interface RawConditional {
  id?: number;
  conditionType: string;
  conditionRule: string;
  conditionElement?: number;
  conditionValue?: string;
  contentType?: number;
  elements: Array<{ id?: number; elementId: number }>;
}

/** An element of the content type that conditionals can refer to. */
export interface ConditionalElement {
  id: number;
  name: string;
  type: string;
  listId: number;
}

/** Reads the data conditionals need to be resolved to and from friendly names. */
export interface ConditionalLookups {
  listItems(listId: number): Promise<Array<{ id: number; name: string }>>;
  groups(): Promise<Array<{ id: number; name: string }>>;
}

/**
 * What was read from the server for one conditional. `key` identifies the
 * friendly conditional it produced, or is null when the SDK can't represent it.
 */
export interface BaselineEntry {
  key: string | null;
  raw: RawConditional;
  /**
   * A copy of the friendly conditional as last read or written, so references the caller kept can
   * be resolved by ID. It is a copy because the caller edits their own object in place.
   */
  friendly?: ContentTypeConditional;
}

/**
 * Links each friendly conditional the SDK handed out to the baseline entry it came from. An
 * object the caller built themselves has no link, so it is resolved by name, while one that was
 * read keeps pointing at the elements it was read with, even when a name is later reused.
 */
const originOf = new WeakMap<ContentTypeConditional, BaselineEntry>();

/**
 * The links made while building one write. They are only added to the shared record by
 * {@link ConditionalLinks.commit}, after the write succeeded, so a write that is rejected or
 * fails leaves every conditional linked to the stored element it was read with.
 */
export class ConditionalLinks {
  private readonly pending = new Map<ContentTypeConditional, BaselineEntry>();

  get(conditional: ContentTypeConditional): BaselineEntry | undefined {
    return this.pending.get(conditional) ?? originOf.get(conditional);
  }

  set(conditional: ContentTypeConditional, entry: BaselineEntry): void {
    this.pending.set(conditional, entry);
  }

  commit(): void {
    this.pending.forEach((entry, conditional) => originOf.set(conditional, entry));
    this.pending.clear();
  }
}

function snapshotOf(conditional: ContentTypeConditional): ContentTypeConditional {
  return { if: { ...conditional.if } as ConditionalTrigger, show: [...conditional.show] };
}

/** The conditionals as last read from or written to the server. */
export type ConditionalsBaseline = BaselineEntry[];

const ELEMENT_CONDITION_TYPE = 'ELEMENT';
const USER_CONDITION_TYPE = 'USER';
const GROUP_RULE = 'IN_GROUP';
const USER_LEVEL_RULE = 'TYPE';
const DEFAULT_LOOKUP_LANGUAGE = 'en';

const ELEMENT_RULES = [
  { key: 'isEmpty', rule: 'EMPTY', takesValue: false },
  { key: 'isNotEmpty', rule: 'NOT_EMPTY', takesValue: false },
  { key: 'contains', rule: 'CONTAINS', takesValue: true },
  { key: 'doesNotContain', rule: 'NOT_CONTAINS', takesValue: true },
] as const;

const ELEMENT_RULE_KEYS = ELEMENT_RULES.map((entry) => entry.key);
const TRIGGER_KEYS = ['element', 'userInGroup', 'userAtLeast'] as const;
const TEXT_ELEMENT_TYPES = new Set(['plain text', 'html']);
const LIST_ELEMENT_TYPES = new Set([
  'select box',
  'check box',
  'radio button',
  'multi-select list',
  'multiple select',
  'cascading list',
]);

/**
 * Creates lookups that read lists and groups from the instance. List items are read in
 * `language` (the client's configured language) and their names are decoded the way
 * `lists.get()` decodes them, so a name read from a list can be used in a conditional.
 */
export function createConditionalLookups(httpClient: HttpClient, language: string = DEFAULT_LOOKUP_LANGUAGE): ConditionalLookups {
  return {
    async listItems(listId) {
      const list = await httpClient.request<{ items?: Array<{ id: number; name: string }> }>({
        method: 'GET',
        path: `/list/${listId}/${language}?override=false`,
      });
      return (list.items ?? []).map(({ id, name }) => ({ id, name: decodeHtmlEntities(name) }));
    },
    async groups() {
      const groups = await new GroupResource(httpClient).list();
      return groups.map(({ id, name }) => ({ id, name }));
    },
  };
}

/** Wraps lookups so each list and the group set is read at most once per operation. */
function memoiseLookups(lookups: ConditionalLookups): ConditionalLookups {
  const listRequests = new Map<number, ReturnType<ConditionalLookups['listItems']>>();
  let groupRequest: ReturnType<ConditionalLookups['groups']> | undefined;
  return {
    listItems(listId) {
      if (!listRequests.has(listId)) listRequests.set(listId, lookups.listItems(listId));
      return listRequests.get(listId)!;
    },
    groups() {
      groupRequest ??= lookups.groups();
      return groupRequest;
    },
  };
}

function unknownValue(value: unknown): string {
  return `unknown (${value})`;
}

function isListElement(element: ConditionalElement): boolean {
  return LIST_ELEMENT_TYPES.has(element.type.toLowerCase());
}

function supportsValueRules(element: ConditionalElement): boolean {
  return isListElement(element) || TEXT_ELEMENT_TYPES.has(element.type.toLowerCase());
}

function sortedEntries(trigger: object): Array<[string, unknown]> {
  return Object.entries(trigger).sort(([left], [right]) => left.localeCompare(right));
}

/** Identifies a friendly conditional by its content, ignoring property order. */
function conditionalKey(conditional: ContentTypeConditional): string {
  return JSON.stringify({ if: sortedEntries(conditional.if ?? {}), show: conditional.show });
}

function definedKeys(trigger: object): string[] {
  return Object.entries(trigger)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
}

/**
 * Names a group by its name, or by its ID when another group has the same name, because
 * two rules for same-named groups would otherwise look identical.
 */
async function describeGroup(groupId: string, lookups: ConditionalLookups): Promise<string | number> {
  try {
    const groups = await lookups.groups();
    const group = groups.find((candidate) => String(candidate.id) === groupId);
    if (!group) return unknownValue(groupId);
    const isAmbiguous = groups.filter((candidate) => candidate.name === group.name).length > 1;
    return isAmbiguous ? group.id : group.name;
  } catch (error) {
    debugWarn(`Failed to resolve group ${groupId} for a conditional`, error);
    return unknownValue(groupId);
  }
}

async function describeListItem(element: ConditionalElement, itemId: string, lookups: ConditionalLookups): Promise<string> {
  try {
    const items = await lookups.listItems(element.listId);
    return items.find((item) => String(item.id) === itemId)?.name ?? unknownValue(itemId);
  } catch (error) {
    debugWarn(`Failed to resolve list item ${itemId} for a conditional on "${element.name}"`, error);
    return unknownValue(itemId);
  }
}

function describeUserLevel(value: string | undefined): string {
  const level = AUTH_LEVEL_MAP[Number(value)];
  const isConditionalLevel = (CONDITIONAL_USER_LEVELS as readonly string[]).includes(level);
  return isConditionalLevel ? level : unknownValue(value);
}

async function describeElementTrigger(
  raw: RawConditional,
  elementsById: Map<number, ConditionalElement>,
  lookups: ConditionalLookups,
): Promise<ElementTrigger | null> {
  const rule = ELEMENT_RULES.find((entry) => entry.rule === raw.conditionRule);
  if (!rule) return null;
  const source = elementsById.get(raw.conditionElement ?? -1);
  const element = source?.name ?? unknownValue(raw.conditionElement);
  if (!rule.takesValue) return { element, [rule.key]: true } as unknown as ElementTrigger;
  const storedValue = raw.conditionValue ?? '';
  const value = source && isListElement(source) ? await describeListItem(source, storedValue, lookups) : storedValue;
  return { element, [rule.key]: value } as unknown as ElementTrigger;
}

async function describeUserTrigger(raw: RawConditional, lookups: ConditionalLookups): Promise<ConditionalTrigger | null> {
  if (raw.conditionRule === GROUP_RULE) {
    return { userInGroup: await describeGroup(raw.conditionValue ?? '', lookups) };
  }
  if (raw.conditionRule === USER_LEVEL_RULE) {
    return { userAtLeast: describeUserLevel(raw.conditionValue) };
  }
  return null;
}

async function describeConditional(
  raw: RawConditional,
  elementsById: Map<number, ConditionalElement>,
  lookups: ConditionalLookups,
): Promise<ContentTypeConditional | null> {
  const trigger =
    raw.conditionType === ELEMENT_CONDITION_TYPE
      ? await describeElementTrigger(raw, elementsById, lookups)
      : raw.conditionType === USER_CONDITION_TYPE
        ? await describeUserTrigger(raw, lookups)
        : null;
  if (!trigger) return null;
  const show = raw.elements.map(({ elementId }) => elementsById.get(elementId)?.name ?? unknownValue(elementId));
  return { if: trigger, show };
}

/**
 * Converts the conditionals stored on a content type to friendly ones, and
 * records what was read so unchanged conditionals can be written back exactly.
 *
 * A conditional the SDK can't represent (an unrecognised type or rule) is left
 * out of the friendly list but kept in the baseline, so a later save carries it
 * through. A value that can't be resolved reads as `unknown (<id>)`. A failed
 * lookup is not an error here; the value reads as unknown.
 */
export async function readConditionals(
  rawConditionals: RawConditional[] | undefined,
  elements: ConditionalElement[],
  lookups: ConditionalLookups,
): Promise<{ conditionals: ContentTypeConditional[]; baseline: ConditionalsBaseline }> {
  const elementsById = new Map(elements.map((element) => [element.id, element]));
  const memoisedLookups = memoiseLookups(lookups);
  const conditionals: ContentTypeConditional[] = [];
  const baseline: ConditionalsBaseline = [];
  for (const raw of rawConditionals ?? []) {
    const conditional = await describeConditional(raw, elementsById, memoisedLookups);
    const entry: BaselineEntry = { key: conditional ? conditionalKey(conditional) : null, raw, friendly: conditional ? snapshotOf(conditional) : undefined };
    if (conditional) {
      conditionals.push(conditional);
      originOf.set(conditional, entry);
    }
    baseline.push(entry);
  }
  return { conditionals, baseline };
}

/** Throws unless the value is an array, so a mistaken assignment is reported plainly. */
export function assertConditionalsList(conditionals: unknown): asserts conditionals is ContentTypeConditional[] {
  if (!Array.isArray(conditionals)) throw new Error('"conditionals" must be an array');
}

/** True when the conditionals differ from what was read, ignoring order and conditionals the SDK can't represent. */
export function conditionalsDiffer(conditionals: ContentTypeConditional[], baseline: ConditionalsBaseline): boolean {
  assertConditionalsList(conditionals);
  const currentKeys = conditionals.map(conditionalKey).sort();
  const baselineKeys = baseline.flatMap((entry) => (entry.key === null ? [] : [entry.key])).sort();
  return currentKeys.length !== baselineKeys.length || currentKeys.some((key, index) => key !== baselineKeys[index]);
}

interface ResolutionContext {
  elementsByName: Map<string, ConditionalElement>;
  lookups: ConditionalLookups;
  /** The trigger element a changed conditional kept from what was read, and the name it used then. */
  inheritedSource?: { name: string; element: ConditionalElement };
  /** The shown elements a changed conditional kept from what was read, by the name it used then. */
  inheritedTargets: Map<string, ConditionalElement>;
  /** Old name to new name for elements renamed in this write, for names that no element has any more. */
  renames: Map<string, string>;
}

function describeValidElements(context: ResolutionContext): string {
  return Array.from(context.elementsByName.keys()).join(', ');
}

function findSourceElement(name: string, context: ResolutionContext): ConditionalElement {
  const inherited = context.inheritedSource?.name === name ? context.inheritedSource.element : undefined;
  return inherited ?? findElement(name, context);
}

function findTargetElement(name: string, context: ResolutionContext): ConditionalElement {
  return context.inheritedTargets.get(name) ?? findElement(name, context);
}

function findElement(name: string, context: ResolutionContext): ConditionalElement {
  const element = context.elementsByName.get(name)
    ?? context.elementsByName.get(context.renames.get(name) ?? '');
  if (!element) {
    throw new Error(`Element "${name}" does not exist on this content type. Valid elements: ${describeValidElements(context)}`);
  }
  return element;
}

function assertShowTargets(conditional: ContentTypeConditional): void {
  const { show } = conditional;
  const isNonEmptyList = Array.isArray(show) && show.length > 0 && show.every((name) => typeof name === 'string');
  if (!isNonEmptyList) {
    throw new Error('Each conditional\'s "show" must list at least one element name');
  }
}

function assertExactlyOneTriggerKind(trigger: object | undefined): asserts trigger is Record<string, unknown> {
  if (!trigger || typeof trigger !== 'object' || definedKeys(trigger).length === 0) {
    throw new Error('Each conditional\'s "if" must contain "element", "userInGroup" or "userAtLeast"');
  }
  const keys = definedKeys(trigger);
  const kindsPresent = TRIGGER_KEYS.filter((kind) => keys.includes(kind));
  const hasStrayKeys = kindsPresent[0] !== 'element' && keys.length > 1;
  if (kindsPresent.length !== 1 || hasStrayKeys) {
    throw new Error('Specify exactly one of "element", "userInGroup" or "userAtLeast" in "if"');
  }
}

function pickElementRule(trigger: Record<string, unknown>): (typeof ELEMENT_RULES)[number] {
  const ruleKeys = definedKeys(trigger).filter((key) => key !== 'element');
  const knownRuleKeys = ruleKeys.filter((key) => (ELEMENT_RULE_KEYS as readonly string[]).includes(key));
  if (ruleKeys.length !== 1 || knownRuleKeys.length !== 1) {
    throw new Error(`Specify exactly one of ${ELEMENT_RULE_KEYS.join(', ')} for element "${String(trigger.element)}"`);
  }
  return ELEMENT_RULES.find((entry) => entry.key === knownRuleKeys[0])!;
}

async function resolveListItemId(element: ConditionalElement, itemName: string, lookups: ConditionalLookups): Promise<string> {
  let items: Array<{ id: number; name: string }>;
  try {
    items = await lookups.listItems(element.listId);
  } catch (cause) {
    throw new Error(`Could not read the list for element "${element.name}" to resolve "${itemName}"`, { cause });
  }
  const match = items.find((item) => item.name === itemName);
  if (!match) {
    const validItems = items.map((item) => item.name).join(', ');
    throw new Error(`"${itemName}" is not an item of the list for element "${element.name}". Valid items: ${validItems}`);
  }
  return String(match.id);
}

async function resolveRuleValue(
  element: ConditionalElement,
  rule: (typeof ELEMENT_RULES)[number],
  value: unknown,
  lookups: ConditionalLookups,
): Promise<string> {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`"${rule.key}" needs a value for element "${element.name}"`);
  }
  return isListElement(element) ? resolveListItemId(element, value, lookups) : value;
}

async function resolveElementTrigger(
  trigger: Record<string, unknown>,
  targets: ConditionalElement[],
  context: ResolutionContext,
): Promise<Pick<RawConditional, 'conditionType' | 'conditionRule' | 'conditionElement' | 'conditionValue'>> {
  const source = findSourceElement(String(trigger.element), context);
  const rule = pickElementRule(trigger);
  if (targets.some((target) => target.id === source.id)) {
    throw new Error(`Element "${source.name}" cannot be shown based on its own value`);
  }
  const ruleValue = trigger[rule.key];
  if (!rule.takesValue) {
    if (ruleValue !== true) throw new Error(`"${rule.key}" must be true`);
    return { conditionType: ELEMENT_CONDITION_TYPE, conditionRule: rule.rule, conditionElement: source.id };
  }
  if (!supportsValueRules(source)) {
    throw new Error(`Element "${source.name}" is type "${source.type}", which only supports isEmpty and isNotEmpty`);
  }
  const conditionValue = await resolveRuleValue(source, rule, ruleValue, context.lookups);
  return { conditionType: ELEMENT_CONDITION_TYPE, conditionRule: rule.rule, conditionElement: source.id, conditionValue };
}

async function resolveGroupId(group: string | number, lookups: ConditionalLookups): Promise<string> {
  let groups: Array<{ id: number; name: string }>;
  try {
    groups = await lookups.groups();
  } catch (cause) {
    throw new Error(`Could not read the groups to resolve "${group}"`, { cause });
  }
  if (typeof group === 'number') {
    if (!groups.some((candidate) => candidate.id === group)) throw new Error(`Group ${group} not found`);
    return String(group);
  }
  const matches = groups.filter((candidate) => candidate.name === group);
  if (matches.length > 1) {
    const ids = matches.map((match) => match.id).join(', ');
    throw new Error(`More than one group is named "${group}" (ids ${ids}). Use the group ID instead`);
  }
  if (matches.length === 0) {
    const validGroups = groups.map((candidate) => candidate.name).join(', ');
    throw new Error(`Group "${group}" not found. Valid groups: ${validGroups}`);
  }
  return String(matches[0].id);
}

function resolveUserLevel(level: unknown): string {
  const isValid = (CONDITIONAL_USER_LEVELS as readonly unknown[]).includes(level);
  if (!isValid) {
    throw new Error(`Unknown user level "${String(level)}". Valid levels: ${CONDITIONAL_USER_LEVELS.join(', ')}`);
  }
  return String(AUTH_LEVEL_REVERSE[level as string]);
}

async function resolveNewConditional(conditional: ContentTypeConditional, context: ResolutionContext): Promise<RawConditional> {
  assertExactlyOneTriggerKind(conditional?.if);
  assertShowTargets(conditional);
  const trigger = conditional.if as unknown as Record<string, unknown>;
  const targets = conditional.show.map((name) => findTargetElement(name, context));
  const elements = targets.map((target) => ({ elementId: target.id }));
  if ('element' in trigger) {
    return { ...(await resolveElementTrigger(trigger, targets, context)), elements };
  }
  if ('userInGroup' in trigger) {
    const conditionValue = await resolveGroupId(trigger.userInGroup as string | number, context.lookups);
    return { conditionType: USER_CONDITION_TYPE, conditionRule: GROUP_RULE, conditionValue, elements };
  }
  const conditionValue = resolveUserLevel(trigger.userAtLeast);
  return { conditionType: USER_CONDITION_TYPE, conditionRule: USER_LEVEL_RULE, conditionValue, elements };
}

/** Options for {@link buildRawConditionals}. */
export interface BuildConditionalsOptions {
  /** Drop the conditionals the SDK can't represent too, because the whole set is being cleared. */
  dropUnrepresentable?: boolean;
  /** Elements renamed in this write, old name to new name. */
  renames?: Map<string, string>;
}

/**
 * Builds the conditionals to send to Terminalfour from the friendly ones.
 *
 * Terminalfour replaces the whole set on every write, so nothing may be lost
 * silently. A conditional identical to one that was read is sent back exactly as
 * read (keeping its IDs and any value the SDK can't resolve) and is not
 * validated again. Only added or modified conditionals are validated and
 * resolved, and a conditional the SDK can't represent is always carried through.
 * A conditional is removed only by leaving it out of the list. When `dropUnrepresentable`
 * is set, the ones the SDK can't represent are dropped as well.
 *
 * Returns the raw conditionals to send and the baseline to use for the next write.
 */
export async function buildRawConditionals(
  conditionals: ContentTypeConditional[],
  baseline: ConditionalsBaseline,
  elements: ConditionalElement[],
  lookups: ConditionalLookups,
  options: BuildConditionalsOptions = {},
  links: ConditionalLinks = new ConditionalLinks(),
): Promise<{ raw: RawConditional[]; baseline: ConditionalsBaseline; conditionals: ContentTypeConditional[] }> {
  assertConditionalsList(conditionals);
  const renames = options.renames ?? new Map<string, string>();
  const elementsById = new Map(elements.map((element) => [element.id, element]));
  const context: ResolutionContext = {
    elementsByName: new Map(elements.map((element) => [element.name, element])),
    lookups: memoiseLookups(lookups),
    inheritedTargets: new Map(),
    renames,
  };
  const reusedNames = new Set([...renames.keys()].filter((name) => context.elementsByName.has(name)));
  const unclaimed = baseline.filter((entry) => entry.key !== null);
  const nextBaseline: ConditionalsBaseline = [];
  const nextConditionals: ContentTypeConditional[] = [];
  for (const conditional of conditionals) {
    const entry = claimBaselineEntry(conditional, unclaimed, reusedNames, links);
    const raw = entry && entry.key === conditionalKey(conditional)
      ? entry.raw
      : await resolveNewConditional(conditional, { ...context, ...inheritedElements(entry, conditional, elementsById, links) });
    const friendly = withCurrentNames(conditional, raw, elementsById);
    const nextEntry: BaselineEntry = { key: conditionalKey(friendly), raw, friendly: snapshotOf(friendly) };
    links.set(friendly, nextEntry);
    nextBaseline.push(nextEntry);
    nextConditionals.push(friendly);
  }
  if (!options.dropUnrepresentable) {
    nextBaseline.push(...baseline.filter((entry) => entry.key === null));
  }
  return { raw: nextBaseline.map((entry) => entry.raw), baseline: nextBaseline, conditionals: nextConditionals };
}

function referencedNames(conditional: ContentTypeConditional): string[] {
  const trigger = conditional?.if as ConditionalTrigger | undefined;
  const source = trigger && 'element' in trigger ? [trigger.element] : [];
  return [...source, ...(Array.isArray(conditional?.show) ? conditional.show : [])];
}

/**
 * Finds the baseline entry a conditional came from: the one it was read as, or an unchanged
 * look-alike the caller built. A look-alike is only matched while no element name it uses has
 * been reused by a different element, because then the same words could mean either element.
 */
function claimBaselineEntry(
  conditional: ContentTypeConditional,
  unclaimed: BaselineEntry[],
  reusedNames: ReadonlySet<string>,
  links: ConditionalLinks,
): BaselineEntry | undefined {
  const origin = links.get(conditional);
  const originIndex = origin ? unclaimed.indexOf(origin) : -1;
  if (originIndex >= 0) return unclaimed.splice(originIndex, 1)[0];
  if (referencedNames(conditional).some((name) => reusedNames.has(name))) return undefined;
  const key = conditionalKey(conditional);
  const matchIndex = unclaimed.findIndex((entry) => entry.key === key);
  return matchIndex >= 0 ? unclaimed.splice(matchIndex, 1)[0] : undefined;
}

/**
 * The elements a changed conditional still refers to as it did when it was read. The trigger
 * element is kept when its name is unchanged, and each shown element whose name is still listed.
 * They are kept apart, so a name used for the trigger on read can mean another element as a target.
 */
function inheritedElements(
  entry: BaselineEntry | undefined,
  conditional: ContentTypeConditional,
  elementsById: Map<number, ConditionalElement>,
  links: ConditionalLinks,
): Pick<ResolutionContext, 'inheritedSource' | 'inheritedTargets'> {
  const inheritedTargets = new Map<string, ConditionalElement>();
  const read = entry?.friendly;
  if (!entry || !read || links.get(conditional) !== entry) return { inheritedTargets };
  const elementOf = (id: number | undefined) => (id === undefined ? undefined : elementsById.get(id));
  const trigger = conditional.if as ConditionalTrigger | undefined;
  const sourceElement = 'element' in read.if && trigger && 'element' in trigger && trigger.element === read.if.element
    ? elementOf(entry.raw.conditionElement)
    : undefined;
  read.show.forEach((name, index) => {
    const element = elementOf(entry.raw.elements[index]?.elementId);
    if (element && conditional.show.includes(name)) inheritedTargets.set(name, element);
  });
  const inheritedSource = sourceElement && 'element' in read.if ? { name: read.if.element, element: sourceElement } : undefined;
  return { inheritedSource, inheritedTargets };
}

/**
 * The conditional with each element named as it is now, found by the ID it was stored with. After
 * a rename the caller's object still says the old name until this runs. Returns the same object
 * when nothing differs.
 */
function withCurrentNames(
  conditional: ContentTypeConditional,
  raw: RawConditional,
  elementsById: Map<number, ConditionalElement>,
): ContentTypeConditional {
  const trigger = conditional.if as ConditionalTrigger;
  const sourceName = raw.conditionType === ELEMENT_CONDITION_TYPE && raw.conditionElement !== undefined
    ? elementsById.get(raw.conditionElement)?.name
    : undefined;
  const nextTrigger = 'element' in trigger && sourceName !== undefined && sourceName !== trigger.element
    ? { ...trigger, element: sourceName }
    : trigger;
  const hasMatchingTargets = raw.elements.length === conditional.show.length;
  const show = hasMatchingTargets
    ? conditional.show.map((name, index) => elementsById.get(raw.elements[index].elementId)?.name ?? name)
    : conditional.show;
  const isUnchanged = nextTrigger === trigger && show.every((name, index) => name === conditional.show[index]);
  return isUnchanged ? conditional : { if: nextTrigger, show };
}

/** An element that was removed from the content type. */
export interface RemovedElement {
  id: number;
  name: string;
}

interface AdjustedConditionals {
  conditionals: ContentTypeConditional[];
  baseline: ConditionalsBaseline;
}

/**
 * Removes what depends on elements that are being removed. A conditional whose condition
 * element was removed is dropped, a removed element is taken out of every `show` list, and a
 * conditional left with nothing to show because of that is dropped. Without this the write
 * would send the removed element's ID as a target.
 *
 * A conditional that was read is matched to the removed elements by ID, through the entry it
 * was read as, so a target that was renamed before it was removed is still found. Conditionals
 * the caller built are matched by name, unless a current element has that name (`existingNames`),
 * because then the caller means that element. A conditional the caller changed keeps what it still
 * refers to, even when the target it was read with has gone. One that had nothing to show
 * before is left alone, so building the write rejects it instead of erasing it.
 */
export function dropRemovedElements(
  conditionals: ContentTypeConditional[],
  baseline: ConditionalsBaseline,
  removed: RemovedElement[],
  links: ConditionalLinks = new ConditionalLinks(),
  existingNames: ReadonlySet<string> = new Set(),
): AdjustedConditionals {
  if (removed.length === 0) return { conditionals, baseline };
  const removedNames = new Set(removed.map((element) => element.name).filter((name) => !existingNames.has(name)));
  const removedIds = new Set(removed.map((element) => element.id));
  const unclaimed = baseline.filter((entry) => entry.key !== null);
  const nextConditionals: ContentTypeConditional[] = [];
  const nextBaseline: ConditionalsBaseline = [];

  for (const conditional of conditionals) {
    const origin = links.get(conditional);
    const entryIndex = origin ? unclaimed.indexOf(origin) : -1;
    const entry = entryIndex >= 0 ? unclaimed.splice(entryIndex, 1)[0] : undefined;
    const read = entry?.friendly;
    const readRemovedNames = new Set(
      read ? read.show.filter((_, index) => removedIds.has(entry!.raw.elements[index]?.elementId)) : [],
    );
    const sourceRemoved = entry !== undefined && isSourceRemoved(entry.raw, removedIds);
    const keepsRemovedSource = sourceRemoved && read !== undefined && hasSameSource(read, conditional);
    const live = keepsRemovedSource ? null : pruneLive(conditional, removedNames, readRemovedNames);
    if (live && entry) {
      const prunedRead = read ? pruneSnapshot(read, readRemovedNames) : undefined;
      const nextEntry: BaselineEntry = {
        key: prunedRead && prunedRead.show.length > 0 ? conditionalKey(prunedRead) : entry.key,
        raw: withoutElements(entry.raw, removedIds),
        friendly: prunedRead,
      };
      links.set(live, nextEntry);
      nextBaseline.push(nextEntry);
    }
    if (live) nextConditionals.push(live);
  }

  const carriedOver = [...unclaimed, ...baseline.filter((entry) => entry.key === null)];
  for (const entry of carriedOver) {
    if (isSourceRemoved(entry.raw, removedIds)) continue;
    const raw = withoutElements(entry.raw, removedIds);
    const isEmptiedByRemoval = raw.elements.length === 0 && entry.raw.elements.length > 0;
    if (!isEmptiedByRemoval) nextBaseline.push({ ...entry, raw });
  }
  return { conditionals: nextConditionals, baseline: nextBaseline };
}

function hasSameSource(read: ContentTypeConditional, conditional: ContentTypeConditional): boolean {
  const trigger = conditional.if as ConditionalTrigger | undefined;
  return 'element' in read.if && trigger !== undefined && 'element' in trigger && trigger.element === read.if.element;
}

function isSourceRemoved(raw: RawConditional, removedIds: ReadonlySet<number>): boolean {
  return raw.conditionType === ELEMENT_CONDITION_TYPE && removedIds.has(raw.conditionElement ?? NaN);
}

function withoutElements(raw: RawConditional, removedIds: ReadonlySet<number>): RawConditional {
  const elements = raw.elements.filter(({ elementId }) => !removedIds.has(elementId));
  return elements.length === raw.elements.length ? raw : { ...raw, elements };
}

function pruneSnapshot(read: ContentTypeConditional, removedNames: ReadonlySet<string>): ContentTypeConditional {
  return { if: read.if, show: read.show.filter((name) => !removedNames.has(name)) };
}

/**
 * The conditional without the removed elements, or null when it should go: its condition element
 * was removed, or the removal left it with nothing to show.
 */
function pruneLive(
  conditional: ContentTypeConditional,
  removedNames: ReadonlySet<string>,
  readRemovedNames: ReadonlySet<string>,
): ContentTypeConditional | null {
  const source = 'element' in (conditional.if ?? {}) ? (conditional.if as ElementTrigger).element : undefined;
  if (source !== undefined && removedNames.has(source)) return null;
  if (!Array.isArray(conditional.show) || conditional.show.length === 0) return conditional;
  const show = conditional.show.filter((name) => !removedNames.has(name) && !readRemovedNames.has(name));
  if (show.length === 0) return null;
  return show.length === conditional.show.length ? conditional : { ...conditional, show };
}

/** True when two friendly lists hold the same conditionals, ignoring order. */
export function sameConditionals(left: ContentTypeConditional[], right: ContentTypeConditional[]): boolean {
  const keys = (list: ContentTypeConditional[]) => list.map(conditionalKey).sort();
  const [leftKeys, rightKeys] = [keys(left), keys(right)];
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index]);
}

function rawSignature(raw: RawConditional): string {
  const targets = raw.elements.map(({ elementId }) => String(elementId)).sort();
  return JSON.stringify([raw.conditionType, raw.conditionRule, String(raw.conditionElement ?? ''), raw.conditionValue ?? '', targets]);
}

/**
 * True when a stored set holds the conditions that were written, ignoring condition IDs and
 * order. A written condition that refers to a new element by its temporary (negative) ID
 * matches only after {@link resolveTemporaryElementIds} has replaced it with the stored ID.
 */
export function rawConditionalsMatch(stored: RawConditional[] | undefined, written: RawConditional[]): boolean {
  const storedList = stored ?? [];
  if (storedList.length !== written.length) return false;
  const signatures = (list: RawConditional[]) => list.map(rawSignature).sort();
  const writtenSignatures = signatures(written);
  return signatures(storedList).every((signature, index) => signature === writtenSignatures[index]);
}

/** True when a stored set still refers to a temporary (negative) element ID. */
export function hasTemporaryElementIds(stored: RawConditional[] | undefined): boolean {
  return (stored ?? []).some((raw) => (raw.conditionElement ?? 0) < 0 || raw.elements.some(({ elementId }) => elementId < 0));
}

/**
 * Replaces the temporary element IDs in a written set with the IDs the server stored them
 * under. An ID with no entry in `storedIds` is left as it is, so the set can't match a stored
 * set until the new element is readable.
 */
export function resolveTemporaryElementIds(written: RawConditional[], storedIds: Map<number, number>): RawConditional[] {
  const stored = (id: number): number => storedIds.get(id) ?? id;
  return written.map((raw) => ({
    ...raw,
    conditionElement: raw.conditionElement === undefined ? undefined : stored(raw.conditionElement),
    elements: raw.elements.map((element) => ({ ...element, elementId: stored(element.elementId) })),
  }));
}
