import { expect, test } from '@playwright/test';
import { FAKE_OPENAI_PORT } from '../../playwright.config';
import { startFakeChatGpt } from '../helpers/fake-chatgpt';
import { newOwner } from './access';

// BE52: the owner chooses the AI, the model and the key in the app. The server of the e2e tests cannot reach a provider.

const KEY = 'sk-ant-invented-key-for-e2e-0000WXYZ';

test('an owner sets the AI, tests the connection and goes back to the server settings', async ({ page }) => {
  test.slow();
  await newOwner(page);
  await page.goto('/instellingen');
  await page.getByRole('button', { name: 'AI-instellingen' }).click();
  await expect(page.getByRole('heading', { name: 'AI-instellingen' })).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');

  await page.getByLabel('Aanbieder').selectOption({ label: 'Claude (Anthropic)' });
  await page.getByRole('button', { name: 'Opslaan' }).click();
  await expect(page.getByTestId('form-error')).toContainText('Vul de API-sleutel');

  await page.getByLabel('Model').fill('claude-opus-5-6');
  await page.getByLabel('API-sleutel').fill(KEY);
  await page.getByRole('button', { name: 'Verbinding testen' }).click();
  await expect(page.getByTestId('form-error')).toContainText('Anthropic is niet bereikbaar', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Opslaan' }).click();
  await expect(page.getByTestId('form-success')).toHaveText('AI-instellingen opgeslagen.');
  await expect(page.getByTestId('ai-status')).toContainText('Claude (Anthropic), model claude-opus-5-6, ingesteld op deze pagina');

  // After a reload the server sends the last four characters and nothing more of the key.
  await page.reload();
  await expect(page.getByText('eindigt op WXYZ')).toBeVisible();
  expect(await page.content()).not.toContain(KEY);
  await expect(page.getByLabel('API-sleutel')).toHaveValue('');
  await page.waitForLoadState('networkidle');

  // Another provider needs its own key.
  await page.getByLabel('Aanbieder').selectOption({ label: 'OpenAI' });
  await expect(page.getByText('eindigt op WXYZ')).toHaveCount(0);
  await expect(page.getByLabel('Model')).toHaveValue('');

  await page.getByLabel('Aanbieder').selectOption({ label: 'Alleen op deze computer' });
  await expect(page.getByLabel('API-sleutel')).toHaveCount(0);
  await page.getByRole('button', { name: 'Opslaan' }).click();
  await expect(page.getByTestId('ai-status')).toContainText('alleen lezen op deze computer, ingesteld op deze pagina');
  await page.getByRole('button', { name: 'Wissen en serverinstellingen gebruiken' }).click();
  await expect(page.getByTestId('form-success')).toContainText('De instellingen van de server gelden weer');
});

// BE54, with a local stand-in for OpenAI: the whole way of the browser, from localhost to OpenAI and back through 127.0.0.1.
test('an owner signs in with ChatGPT, refuses once, and disconnects', async ({ page }) => {
  test.slow();
  const openAi = await startFakeChatGpt(FAKE_OPENAI_PORT);
  try {
    await newOwner(page);
    await page.goto('/instellingen/ai');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Aanbieder').selectOption({ label: 'Claude (Anthropic)' });
    await expect(page.getByTestId('ai-key-steps').getByRole('link')).toHaveAttribute('href', 'https://platform.claude.com/keys/api-keys');
    await expect(page.getByTestId('ai-key-steps')).toContainText('Claude-abonnement');
    await expect(page.getByTestId('chatgpt')).toHaveCount(0);

    // Refused at OpenAI.
    await page.route(/\/api\/accounts\/authorize/, (route) => {
      const q = new URL(route.request().url()).searchParams;
      return route.fulfill({ status: 302, headers: { location: `${q.get('redirect_uri')}?error=access_denied&state=${q.get('state')}` } });
    });
    await page.getByLabel('Aanbieder').selectOption({ label: 'OpenAI' });
    await page.getByRole('button', { name: 'Aanmelden met ChatGPT' }).click();
    await expect(page.getByTestId('form-error')).toContainText('geweigerd', { timeout: 30_000 });
    await page.unroute(/\/api\/accounts\/authorize/);
    await page.waitForLoadState('networkidle');

    await page.getByLabel('Aanbieder').selectOption({ label: 'OpenAI' });
    await page.getByRole('button', { name: 'Aanmelden met ChatGPT' }).click();
    await expect(page.getByTestId('form-success')).toContainText('Aangemeld met ChatGPT', { timeout: 30_000 });
    // Back on the name with the session, and without the code in the address.
    expect(new URL(page.url()).hostname).toBe('localhost');
    expect(new URL(page.url()).search).toBe('?chatgpt=gelukt');
    await expect(page.getByTestId('chatgpt')).toContainText('owner@example.test');
    await expect(page.getByTestId('ai-status')).toContainText('met je ChatGPT-abonnement');
    expect(await page.content()).not.toMatch(/access-[0-9a-f]{8}|refresh-[0-9a-f]{8}|eyJ/);
    await page.waitForLoadState('networkidle');

    await page.getByLabel('Model').fill('gpt-6.2-sol');
    await page.getByRole('button', { name: 'Verbinding testen' }).click();
    await expect(page.getByTestId('form-success')).toContainText('De aanmelding werkt');
    await page.getByRole('button', { name: 'ChatGPT ontkoppelen' }).click();
    await expect(page.getByTestId('form-success')).toContainText('De instellingen van de server gelden weer');
    expect(openAi.live.refresh.size).toBe(0);
  } finally {
    await openAi.close();
  }
});
