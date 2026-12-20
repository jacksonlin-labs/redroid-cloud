-- T17: restrict agent model providers to the two supported adapters.
ALTER TABLE agent_model_configs
    ADD CONSTRAINT agent_model_configs_provider_check CHECK (
        provider IN ('anthropic', 'openai-compatible')
    );
