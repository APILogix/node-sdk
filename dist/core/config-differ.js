/**
 * Diff two remote config snapshots. Returns section-level flags, subsystem fast flags,
 * structured change collections, and detailed field-level change descriptors.
 *
 * Guaranteed crash-proof against null/undefined or corrupted input objects.
 */
export function diffConfigs(oldConfig, newConfig) {
    const changes = new Map();
    const fieldChanges = [];
    const addedKeys = [];
    const removedKeys = [];
    const modifiedKeys = [];
    // Fast path: identical reference or both null/undefined
    if (oldConfig === newConfig || (!oldConfig && !newConfig)) {
        return createEmptyDiff();
    }
    // Handle null/undefined boundary cases gracefully
    const safeOld = (oldConfig ?? {});
    const safeNew = (newConfig ?? {});
    // 1. Top-Level Section Equality Checks (ignoring removed profiling keys with zero allocations)
    const sdkChanged = !deepEqual(safeOld['sdk'], safeNew['sdk']);
    const featuresChanged = !deepEqualIgnoringKey(safeOld['features'], safeNew['features'], 'profiling');
    const killswitchesChanged = !deepEqualIgnoringKey(safeOld['killswitches'], safeNew['killswitches'], 'disableProfiling');
    const samplingChanged = !samplingEqual(safeOld['sampling'], safeNew['sampling']);
    const transportChanged = !transportEqual(safeOld['transport'], safeNew['transport']);
    const privacyChanged = !deepEqual(safeOld['privacy'], safeNew['privacy']);
    const limitsChanged = !deepEqual(safeOld['limits'], safeNew['limits']);
    const instrumentationChanged = !deepEqual(safeOld['instrumentation'], safeNew['instrumentation']);
    const entitlementsChanged = !deepEqualIgnoringKey(safeOld['entitlements'], safeNew['entitlements'], 'profiling');
    // Optional subsystem sections
    const offlineQueueChanged = safeOld['offlineQueue'] !== undefined || safeNew['offlineQueue'] !== undefined
        ? !deepEqual(safeOld['offlineQueue'], safeNew['offlineQueue'])
        : false;
    const errorsSectionChanged = safeOld['errors'] !== undefined || safeNew['errors'] !== undefined
        ? !deepEqual(safeOld['errors'], safeNew['errors'])
        : false;
    const tracingSectionChanged = safeOld['tracing'] !== undefined || safeNew['tracing'] !== undefined
        ? !deepEqual(safeOld['tracing'], safeNew['tracing'])
        : false;
    const metricsSectionChanged = safeOld['metrics'] !== undefined || safeNew['metrics'] !== undefined
        ? !deepEqual(safeOld['metrics'], safeNew['metrics'])
        : false;
    const logsSectionChanged = safeOld['logs'] !== undefined || safeNew['logs'] !== undefined
        ? !deepEqual(safeOld['logs'], safeNew['logs'])
        : false;
    const cronsSectionChanged = safeOld['crons'] !== undefined || safeNew['crons'] !== undefined
        ? !deepEqual(safeOld['crons'], safeNew['crons'])
        : false;
    // 2. Recursive Property Traversal across all relevant sections
    if (sdkChanged)
        collectChanges('sdk', safeOld['sdk'], safeNew['sdk'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (featuresChanged)
        collectChanges('features', safeOld['features'], safeNew['features'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (killswitchesChanged)
        collectChanges('killswitches', safeOld['killswitches'], safeNew['killswitches'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (samplingChanged)
        collectChanges('sampling', safeOld['sampling'], safeNew['sampling'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (transportChanged)
        collectChanges('transport', safeOld['transport'], safeNew['transport'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (privacyChanged)
        collectChanges('privacy', safeOld['privacy'], safeNew['privacy'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (limitsChanged)
        collectChanges('limits', safeOld['limits'], safeNew['limits'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (instrumentationChanged)
        collectChanges('instrumentation', safeOld['instrumentation'], safeNew['instrumentation'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (entitlementsChanged)
        collectChanges('entitlements', safeOld['entitlements'], safeNew['entitlements'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (offlineQueueChanged)
        collectChanges('offlineQueue', safeOld['offlineQueue'], safeNew['offlineQueue'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (errorsSectionChanged)
        collectChanges('errors', safeOld['errors'], safeNew['errors'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (tracingSectionChanged)
        collectChanges('tracing', safeOld['tracing'], safeNew['tracing'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (metricsSectionChanged)
        collectChanges('metrics', safeOld['metrics'], safeNew['metrics'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (logsSectionChanged)
        collectChanges('logs', safeOld['logs'], safeNew['logs'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    if (cronsSectionChanged)
        collectChanges('crons', safeOld['crons'], safeNew['crons'], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
    // 3. Subsystem Fast-Flag Computation
    const hasChanges = changes.size > 0;
    const tracingChanged = tracingSectionChanged ||
        hasAnyKey(changes, [
            'features.tracing',
            'killswitches.disableTracing',
            'entitlements.tracing',
            'entitlements.customSpans',
            'sampling.traces',
            'sampling.spans',
            'limits.maxSpansPerTrace',
            'limits.maxSpanAttributes',
            'limits.maxAttributeLength',
        ]) ||
        instrumentationChanged ||
        hasKeyPrefix(changes, 'sampling.routes', 'traces') ||
        hasKeyPrefix(changes, 'sampling.routes', 'spans');
    const metricsChanged = metricsSectionChanged ||
        hasAnyKey(changes, [
            'features.metrics',
            'features.runtimeMetrics',
            'features.eventLoopMonitoring',
            'features.gcMonitoring',
            'killswitches.disableMetrics',
            'entitlements.metrics',
            'entitlements.customMetrics',
            'sampling.metrics',
        ]) ||
        hasKeyPrefix(changes, 'sampling.routes', 'metrics');
    const loggingChanged = logsSectionChanged ||
        hasAnyKey(changes, [
            'features.logging',
            'killswitches.disableLogs',
            'entitlements.logging',
            'sampling.logs',
        ]) ||
        hasKeyPrefix(changes, 'sampling.routes', 'logs');
    const errorsChanged = errorsSectionChanged ||
        hasAnyKey(changes, [
            'features.errors',
            'killswitches.disableErrors',
            'entitlements.errors',
            'sampling.errors',
            'sampling.messages',
        ]) ||
        hasKeyPrefix(changes, 'sampling.routes', 'errors') ||
        hasKeyPrefix(changes, 'sampling.routes', 'messages');
    return {
        hasChanges,
        sdkChanged,
        featuresChanged,
        killswitchesChanged,
        samplingChanged,
        transportChanged,
        privacyChanged,
        limitsChanged,
        instrumentationChanged,
        entitlementsChanged,
        offlineQueueChanged,
        tracingChanged,
        metricsChanged,
        loggingChanged,
        errorsChanged,
        errorsSectionChanged,
        tracingSectionChanged,
        metricsSectionChanged,
        logsSectionChanged,
        cronsSectionChanged,
        changes,
        addedKeys: Object.freeze(addedKeys),
        removedKeys: Object.freeze(removedKeys),
        modifiedKeys: Object.freeze(modifiedKeys),
        fieldChanges: Object.freeze(fieldChanges),
    };
}
function createEmptyDiff() {
    return {
        hasChanges: false,
        sdkChanged: false,
        featuresChanged: false,
        killswitchesChanged: false,
        samplingChanged: false,
        transportChanged: false,
        privacyChanged: false,
        limitsChanged: false,
        instrumentationChanged: false,
        entitlementsChanged: false,
        offlineQueueChanged: false,
        tracingChanged: false,
        metricsChanged: false,
        loggingChanged: false,
        errorsChanged: false,
        changes: new Map(),
        addedKeys: Object.freeze([]),
        removedKeys: Object.freeze([]),
        modifiedKeys: Object.freeze([]),
        fieldChanges: Object.freeze([]),
    };
}
export function deepEqual(a, b) {
    if (a === b)
        return true;
    if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b))
        return true;
    if (a === null || b === null || a === undefined || b === undefined)
        return false;
    if (typeof a !== typeof b)
        return false;
    if (typeof a !== 'object')
        return false;
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length)
            return false;
        return a.every((val, idx) => deepEqual(val, b[idx]));
    }
    if (Array.isArray(a) !== Array.isArray(b))
        return false;
    const aObj = a;
    const bObj = b;
    const aKeys = Object.keys(aObj);
    const bKeys = Object.keys(bObj);
    if (aKeys.length !== bKeys.length)
        return false;
    return aKeys.every(key => Object.prototype.hasOwnProperty.call(bObj, key) && deepEqual(aObj[key], bObj[key]));
}
function collectChanges(prefix, oldVal, newVal, changes, fieldChanges, addedKeys, removedKeys, modifiedKeys) {
    // If oldVal is undefined and newVal is a non-null, non-array object:
    if (oldVal === undefined && typeof newVal === 'object' && newVal !== null && !Array.isArray(newVal)) {
        const newObj = newVal;
        const keys = Object.keys(newObj);
        if (keys.length === 0) {
            changes.set(prefix, { old: undefined, new: newVal, changeType: 'added' });
            fieldChanges.push({ path: prefix, previousValue: undefined, nextValue: newVal, type: 'added' });
            addedKeys.push(prefix);
        }
        else {
            for (const key of keys) {
                const subPath = prefix ? `${prefix}.${key}` : key;
                if (isIgnoredProfilingPath(subPath))
                    continue;
                collectChanges(subPath, undefined, newObj[key], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
            }
        }
        return;
    }
    // If newVal is undefined and oldVal is a non-null, non-array object:
    if (newVal === undefined && typeof oldVal === 'object' && oldVal !== null && !Array.isArray(oldVal)) {
        const oldObj = oldVal;
        const keys = Object.keys(oldObj);
        if (keys.length === 0) {
            changes.set(prefix, { old: oldVal, new: undefined, changeType: 'removed' });
            fieldChanges.push({ path: prefix, previousValue: oldVal, nextValue: undefined, type: 'removed' });
            removedKeys.push(prefix);
        }
        else {
            for (const key of keys) {
                const subPath = prefix ? `${prefix}.${key}` : key;
                if (isIgnoredProfilingPath(subPath))
                    continue;
                collectChanges(subPath, oldObj[key], undefined, changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
            }
        }
        return;
    }
    // If either side is not an object or is null/array, treat as leaf property
    if (typeof oldVal !== 'object' ||
        typeof newVal !== 'object' ||
        oldVal === null ||
        newVal === null ||
        Array.isArray(oldVal) ||
        Array.isArray(newVal)) {
        if (!deepEqual(oldVal, newVal)) {
            const type = oldVal === undefined ? 'added' : newVal === undefined ? 'removed' : 'modified';
            changes.set(prefix, { old: oldVal, new: newVal, changeType: type });
            fieldChanges.push({ path: prefix, previousValue: oldVal, nextValue: newVal, type });
            if (type === 'added')
                addedKeys.push(prefix);
            else if (type === 'removed')
                removedKeys.push(prefix);
            else
                modifiedKeys.push(prefix);
        }
        return;
    }
    const oldObj = oldVal;
    const newObj = newVal;
    const allKeys = new Set([...Object.keys(oldObj), ...Object.keys(newObj)]);
    for (const key of allKeys) {
        const subPath = prefix ? `${prefix}.${key}` : key;
        if (isIgnoredProfilingPath(subPath))
            continue;
        const hasOld = Object.prototype.hasOwnProperty.call(oldObj, key);
        const hasNew = Object.prototype.hasOwnProperty.call(newObj, key);
        if (hasOld && !hasNew) {
            collectChanges(subPath, oldObj[key], undefined, changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
        }
        else if (!hasOld && hasNew) {
            collectChanges(subPath, undefined, newObj[key], changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
        }
        else {
            const oVal = oldObj[key];
            const nVal = newObj[key];
            if (!deepEqual(oVal, nVal)) {
                collectChanges(subPath, oVal, nVal, changes, fieldChanges, addedKeys, removedKeys, modifiedKeys);
            }
        }
    }
}
function hasAnyKey(changes, keys) {
    for (const key of keys) {
        if (changes.has(key))
            return true;
    }
    return false;
}
function hasKeyPrefix(changes, prefix, suffix) {
    for (const [key, val] of changes.entries()) {
        if (key.startsWith(prefix)) {
            if (key.endsWith(`.${suffix}`) || key.includes(`.${suffix}.`) || key === `${prefix}.${suffix}`) {
                return true;
            }
            if (val && typeof val === 'object') {
                const oldVal = val.old;
                const newVal = val.new;
                if (oldVal && typeof oldVal === 'object' && suffix in oldVal)
                    return true;
                if (newVal && typeof newVal === 'object' && suffix in newVal)
                    return true;
            }
        }
    }
    return false;
}
function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isIgnoredProfilingPath(path) {
    if (path === 'features.profiling' ||
        path === 'killswitches.disableProfiling' ||
        path === 'entitlements.profiling' ||
        path === 'sampling.profiles' ||
        path === 'transport.routes.profiles' ||
        path === 'transport.connections.maxConnectionsPerRoute.profiles') {
        return true;
    }
    return path.startsWith('sampling.routes.') && path.endsWith('.profiles');
}
function deepEqualIgnoringKey(a, b, ignoredKey) {
    if (a === b)
        return true;
    if (!isPlainRecord(a) || !isPlainRecord(b))
        return deepEqual(a, b);
    let countA = 0;
    for (const key in a) {
        if (!Object.prototype.hasOwnProperty.call(a, key) || key === ignoredKey)
            continue;
        countA++;
        if (!Object.prototype.hasOwnProperty.call(b, key) || !deepEqual(a[key], b[key]))
            return false;
    }
    let countB = 0;
    for (const key in b) {
        if (!Object.prototype.hasOwnProperty.call(b, key) || key === ignoredKey)
            continue;
        countB++;
    }
    return countA === countB;
}
function samplingRoutesEqual(a, b) {
    if (a === b)
        return true;
    if (!isPlainRecord(a) || !isPlainRecord(b))
        return deepEqual(a, b);
    let countA = 0;
    for (const prefix in a) {
        if (!Object.prototype.hasOwnProperty.call(a, prefix))
            continue;
        countA++;
        if (!Object.prototype.hasOwnProperty.call(b, prefix) || !deepEqualIgnoringKey(a[prefix], b[prefix], 'profiles'))
            return false;
    }
    let countB = 0;
    for (const prefix in b) {
        if (!Object.prototype.hasOwnProperty.call(b, prefix))
            continue;
        countB++;
    }
    return countA === countB;
}
function samplingEqual(a, b) {
    if (a === b)
        return true;
    if (!isPlainRecord(a) || !isPlainRecord(b))
        return deepEqual(a, b);
    let countA = 0;
    for (const key in a) {
        if (!Object.prototype.hasOwnProperty.call(a, key) || key === 'profiles')
            continue;
        countA++;
        if (!Object.prototype.hasOwnProperty.call(b, key))
            return false;
        const eq = key === 'routes' ? samplingRoutesEqual(a[key], b[key]) : deepEqual(a[key], b[key]);
        if (!eq)
            return false;
    }
    let countB = 0;
    for (const key in b) {
        if (!Object.prototype.hasOwnProperty.call(b, key) || key === 'profiles')
            continue;
        countB++;
    }
    return countA === countB;
}
function transportConnectionsEqual(a, b) {
    if (a === b)
        return true;
    if (!isPlainRecord(a) || !isPlainRecord(b))
        return deepEqual(a, b);
    let countA = 0;
    for (const key in a) {
        if (!Object.prototype.hasOwnProperty.call(a, key))
            continue;
        countA++;
        if (!Object.prototype.hasOwnProperty.call(b, key))
            return false;
        const eq = key === 'maxConnectionsPerRoute'
            ? deepEqualIgnoringKey(a[key], b[key], 'profiles')
            : deepEqual(a[key], b[key]);
        if (!eq)
            return false;
    }
    let countB = 0;
    for (const key in b) {
        if (!Object.prototype.hasOwnProperty.call(b, key))
            continue;
        countB++;
    }
    return countA === countB;
}
function transportEqual(a, b) {
    if (a === b)
        return true;
    if (!isPlainRecord(a) || !isPlainRecord(b))
        return deepEqual(a, b);
    let countA = 0;
    for (const key in a) {
        if (!Object.prototype.hasOwnProperty.call(a, key))
            continue;
        countA++;
        if (!Object.prototype.hasOwnProperty.call(b, key))
            return false;
        const eq = key === 'routes'
            ? deepEqualIgnoringKey(a[key], b[key], 'profiles')
            : key === 'connections'
                ? transportConnectionsEqual(a[key], b[key])
                : deepEqual(a[key], b[key]);
        if (!eq)
            return false;
    }
    let countB = 0;
    for (const key in b) {
        if (!Object.prototype.hasOwnProperty.call(b, key))
            continue;
        countB++;
    }
    return countA === countB;
}
