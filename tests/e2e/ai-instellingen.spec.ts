import { expect, test } from '@playwright/test';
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
