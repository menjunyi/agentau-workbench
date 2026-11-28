# AgentAU Workbench guides

Installation and operating guides generated with CodeWiki on 2026-11-28, then reconciled against the portable release source. This is a selected guide set, not an exhaustive repository reference.

- [Install and start](environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md): prerequisites, setup, private API-key entry and troubleshooting.
- [Project profile and VM binding](environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md): paths, ports and isolation contract.
- [Runtime and sessions](runtime_and_reasoning/runtime_and_session_api.md): task settings, Stop, persistence and the local API.
- [Desktop observation and authorization](authorized_execution_and_evidence/desktop_observation_and_authorization.md): platform setup and the observe/action/verify cycle.
- [Model transport and diagnostics](runtime_and_reasoning/model_transport_and_diagnostics.md).
- [Continuation and recovery](runtime_and_reasoning/context_continuation_and_recovery.md).
- [Source snapshot](source_snapshot.md): source fingerprints and documentation scope.

Start with the [deployment README](../../README.md). The [acceptance record](../acceptance.md) reports executed checks and remaining destination-machine limits, including the [complete Windows WSL2 route](../wsl2-acceptance.md). Read only relevant guides, compare their source snapshot with current code, and refresh changed behavior before relying on an older guide.
