import { app } from './app';
import { logger } from './lib/logger';
import { warnWithoutPaymentTokensKey } from './api/payment-token';

if (!process.env.CLERK_SECRET_KEY) {
  throw new Error('CLERK_SECRET_KEY environment variable is required');
}

warnWithoutPaymentTokensKey();

const port = process.env.PORT ?? 3000;
app.listen(port, () => {
  logger.info({ port }, 'Backend running');
});
