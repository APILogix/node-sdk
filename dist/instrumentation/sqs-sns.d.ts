export declare function createSqsSnsInstrumentation(sqsEnabled: boolean, snsEnabled: boolean): {
    enable: () => void;
    disable: () => void;
    isEnabled: () => boolean;
    updateConfig: (sqs: boolean, sns: boolean) => void;
    teardown: () => void;
} | null;
