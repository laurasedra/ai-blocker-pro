-- First entries for the auto-updated blocklist. Run after migration 003.
-- Safe to run again: it never changes a row that is already there.
-- These are services the built-in list (extension/rules.json) doesn't cover.

insert into public.blocklist_domains (domain, service) values
  ('grok.com', 'Grok'),
  ('api.x.ai', 'Grok API'),
  ('chat.deepseek.com', 'DeepSeek'),
  ('api.deepseek.com', 'DeepSeek API'),
  ('meta.ai', 'Meta AI'),
  ('copilot.com', 'Microsoft Copilot'),
  ('copilot.cloud.microsoft', 'Microsoft 365 Copilot'),
  ('chat.mistral.ai', 'Mistral chat'),
  ('chat.qwen.ai', 'Qwen'),
  ('kimi.com', 'Kimi'),
  ('api.moonshot.ai', 'Kimi API'),
  ('duck.ai', 'Duck.ai'),
  ('you.com', 'You.com'),
  ('manus.im', 'Manus'),
  ('genspark.ai', 'Genspark'),
  ('polybuzz.ai', 'PolyBuzz'),
  ('openrouter.ai', 'OpenRouter'),
  ('api.cerebras.ai', 'Cerebras API'),
  ('api.deepinfra.com', 'DeepInfra API')
on conflict (domain) do nothing;
