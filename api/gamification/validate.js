import { handleGamificationValidate } from '../_shared/antiFraudEngine.js';

export const config = {
    maxDuration: 15,
    api: {
        bodyParser: {
            sizeLimit: '128kb',
        },
    },
};

export default async function handler(req, res) {
    await handleGamificationValidate(req, res);
}
