/** AWS SQS/SNS spans and bounded W3C MessageAttributes propagation. */
import { trace, SpanKind, propagation, context } from '@opentelemetry/api';
import { resolveModuleSafe, applyIdempotentPatch, withSafeSpan } from './safe-wrapper.js';
const SQS_GUARD = Symbol.for('pulse-sdk.patch.sqs');
const SNS_GUARD = Symbol.for('pulse-sdk.patch.sns');
const MAX_MESSAGE_ATTRIBUTES = 10;
/** Preserve application attributes; propagation must never make a valid send invalid. */
function injectAttributes(input, span) {
    if (!input || typeof input !== 'object')
        return;
    const attributes = { ...(input.MessageAttributes ?? {}) };
    const injected = {};
    propagation.inject(trace.setSpan(context.active(), span), injected);
    let count = Object.keys(attributes).length;
    const keys = Object.keys(injected).sort((a, b) => Number(b === 'traceparent') - Number(a === 'traceparent'));
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(attributes, key) || count < MAX_MESSAGE_ATTRIBUTES) {
            if (!Object.prototype.hasOwnProperty.call(attributes, key))
                count++;
            attributes[key] = { DataType: 'String', StringValue: injected[key] };
        }
    }
    input.MessageAttributes = attributes;
}
export function createSqsSnsInstrumentation(sqsEnabled, snsEnabled) {
    if (!sqsEnabled && !snsEnabled)
        return null;
    let active = true;
    let captureSqs = sqsEnabled;
    let captureSns = snsEnabled;
    const unpatches = [];
    const patch = (moduleName, className, guard, system) => {
        const module = resolveModuleSafe(moduleName);
        const Client = module?.[className] ?? module?.default?.[className];
        if (typeof Client?.prototype?.send !== 'function')
            return;
        applyIdempotentPatch(guard, () => {
            const original = Client.prototype.send;
            const wrapped = function (command, ...args) {
                if (!active || !(system === 'aws.sqs' ? captureSqs : captureSns) || !command)
                    return original.apply(this, [command, ...args]);
                const commandName = command?.constructor?.name ?? '';
                const allowed = system === 'aws.sqs'
                    ? ['SendMessageCommand', 'SendMessageBatchCommand', 'ReceiveMessageCommand']
                    : ['PublishCommand', 'PublishBatchCommand'];
                if (!allowed.includes(commandName))
                    return original.apply(this, [command, ...args]);
                const operation = commandName.replace(/Command$/, '');
                const receive = operation === 'ReceiveMessage';
                const destination = command.input?.QueueUrl ?? command.input?.TopicArn ?? command.input?.TargetArn ?? 'unknown';
                return withSafeSpan(trace.getTracer(`@lynktrace/node-${system === 'aws.sqs' ? 'sqs' : 'sns'}`), `${system === 'aws.sqs' ? 'SQS' : 'SNS'}.${operation}`, {
                    kind: receive ? SpanKind.CONSUMER : SpanKind.PRODUCER,
                    attributes: { 'messaging.system': system, 'messaging.destination': destination,
                        'messaging.operation': receive ? 'receive' : 'send' },
                }, span => {
                    try {
                        if (!receive && command.input) {
                            const entries = command.input.Entries ?? command.input.PublishBatchRequestEntries;
                            if (Array.isArray(entries)) {
                                for (const entry of entries)
                                    injectAttributes(entry, span);
                            }
                            else
                                injectAttributes(command.input, span);
                        }
                    }
                    catch { }
                    return context.with(trace.setSpan(context.active(), span), () => original.apply(this, [command, ...args]));
                });
            };
            Client.prototype.send = wrapped;
            let removed = false;
            const unpatch = () => {
                if (removed)
                    return;
                removed = true;
                if (Client.prototype.send === wrapped)
                    Client.prototype.send = original;
                delete globalThis[guard];
            };
            unpatches.push(unpatch);
            return unpatch;
        });
    };
    if (sqsEnabled)
        patch('@aws-sdk/client-sqs', 'SQSClient', SQS_GUARD, 'aws.sqs');
    if (snsEnabled)
        patch('@aws-sdk/client-sns', 'SNSClient', SNS_GUARD, 'aws.sns');
    // A null result lets the native ESM load hook retry once the module arrives.
    if (!unpatches.length)
        return null;
    return {
        enable: () => { active = true; },
        disable: () => { active = false; },
        isEnabled: () => active,
        updateConfig: (sqs, sns) => {
            captureSqs = sqs;
            captureSns = sns;
            if (sqs)
                patch('@aws-sdk/client-sqs', 'SQSClient', SQS_GUARD, 'aws.sqs');
            if (sns)
                patch('@aws-sdk/client-sns', 'SNSClient', SNS_GUARD, 'aws.sns');
        },
        teardown: () => { active = false; for (const unpatch of unpatches)
            unpatch(); },
    };
}
