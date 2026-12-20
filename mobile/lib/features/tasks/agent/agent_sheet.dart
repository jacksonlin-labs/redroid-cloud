import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/sheet.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';
import 'package:redroid_mobile/features/tasks/run_script/run_script_sheet.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class AgentChoice {
  const AgentChoice({
    required this.goal,
    required this.instanceId,
    required this.modelConfigId,
  });

  final String goal;
  final String instanceId;
  final String modelConfigId;
}

/// 02 §5.11 Agent task: what to do, on which one device, (which model when
/// there is more than one) → start.
class AgentSheet extends StatefulWidget {
  const AgentSheet({required this.models, required this.devices, super.key});

  final List<AgentModelChoice> models;
  final List<DeviceRow> devices;

  @override
  State<AgentSheet> createState() => _AgentSheetState();
}

class _AgentSheetState extends State<AgentSheet> {
  final TextEditingController _goal = TextEditingController();
  String? _device;
  late String? _model = widget.models.isEmpty ? null : widget.models.first.id;

  @override
  void initState() {
    super.initState();
    _goal.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _goal.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final List<DeviceRow> devices = <DeviceRow>[
      ...widget.devices.where(deviceRunnable),
      ...widget.devices.where((DeviceRow d) => !deviceRunnable(d)),
    ];
    final bool ready =
        _goal.text.trim().isNotEmpty && _device != null && _model != null;
    return RcSheet(
      title: l10n.taskNewAgent,
      child: ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
        children: <Widget>[
          if (widget.models.isEmpty)
            Container(
              margin: const EdgeInsets.only(bottom: RcSpace.x3),
              padding: const EdgeInsets.all(RcSpace.x3),
              decoration: BoxDecoration(
                color: palette.warningContainer,
                borderRadius: BorderRadius.circular(RcRadius.md),
              ),
              child: Text(
                l10n.agentNoModels,
                key: const Key('agent-no-models'),
                style: RcType.label.copyWith(color: palette.onWarningContainer),
              ),
            ),
          Text(
            l10n.agentGoalLabel,
            style: RcType.label.copyWith(color: palette.textSecondary),
          ),
          const SizedBox(height: RcSpace.x2),
          TextField(
            key: const Key('agent-goal'),
            controller: _goal,
            minLines: 3,
            maxLines: 6,
            maxLength: 8000,
            buildCounter: (
              BuildContext context, {
              required int currentLength,
              required bool isFocused,
              required int? maxLength,
            }) => null,
            style: RcType.body.copyWith(color: palette.textPrimary),
            decoration: InputDecoration(
              hintText: l10n.agentGoalHint,
              hintStyle: RcType.body.copyWith(color: palette.textTertiary),
              filled: true,
              fillColor: palette.surfaceMuted,
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(RcRadius.md),
                borderSide: BorderSide.none,
              ),
            ),
          ),
          if (widget.models.length > 1) ...<Widget>[
            const SizedBox(height: RcSpace.x4),
            Text(
              l10n.agentModel,
              style: RcType.label.copyWith(color: palette.textSecondary),
            ),
            const SizedBox(height: RcSpace.x2),
            Wrap(
              spacing: RcSpace.x2,
              runSpacing: RcSpace.x2,
              children: <Widget>[
                for (final AgentModelChoice model in widget.models)
                  ChoiceChip(
                    key: Key('agent-model-${model.id}'),
                    label: Text(model.name),
                    selected: _model == model.id,
                    onSelected: (_) => setState(() => _model = model.id),
                  ),
              ],
            ),
          ],
          const SizedBox(height: RcSpace.x4),
          Text(
            l10n.agentPickDevice,
            style: RcType.label.copyWith(color: palette.textSecondary),
          ),
          for (final DeviceRow device in devices)
            DevicePickTile(
              key: Key('agent-device-${device.id}'),
              device: device,
              selected: _device == device.id,
              multi: false,
              onTap: deviceRunnable(device)
                  ? () => setState(() => _device = device.id)
                  : null,
            ),
          const SizedBox(height: RcSpace.x3),
          RcPrimaryButton(
            key: const Key('agent-start'),
            label: l10n.agentStart,
            onPressed: ready
                ? () => Navigator.of(context).pop(
                    AgentChoice(
                      goal: _goal.text.trim(),
                      instanceId: _device!,
                      modelConfigId: _model!,
                    ),
                  )
                : null,
          ),
        ],
      ),
    );
  }
}
