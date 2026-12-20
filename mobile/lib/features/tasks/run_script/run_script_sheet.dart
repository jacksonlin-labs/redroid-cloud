import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/fields.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/core/ui/sheet.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_model.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class RunScriptChoice {
  const RunScriptChoice({required this.scriptId, required this.instanceIds});

  final String scriptId;
  final List<String> instanceIds;
}

/// A device automation can start on now. One someone holds — including this
/// user — would fail DEVICE_BUSY (automation yields to people), so it is
/// shown with the reason but cannot be picked.
bool deviceRunnable(DeviceRow device) =>
    device.tone == DeviceTone.idle && !device.selfHere && !device.offline;

String? deviceUnavailableReason(AppLocalizations l10n, DeviceRow device) {
  if (deviceRunnable(device)) return null;
  if (device.selfHere) return l10n.deviceSelfHere;
  if (device.promptReleaseElsewhere) return l10n.deviceSelfElsewhere;
  if (device.tone == DeviceTone.occupied) {
    final String? user = device.occupant;
    return user == null
        ? l10n.deviceOccupiedUnknown
        : l10n.deviceOccupied(user);
  }
  return l10n.deviceStopped;
}

/// 02 §5.11 run script: step 1 picks a published script (search, version,
/// description), step 2 picks devices; the sheet pops with the choice.
class RunScriptSheet extends StatefulWidget {
  const RunScriptSheet({
    required this.scripts,
    required this.devices,
    super.key,
  });

  final List<ScriptSummary> scripts;
  final List<DeviceRow> devices;

  @override
  State<RunScriptSheet> createState() => _RunScriptSheetState();
}

class _RunScriptSheetState extends State<RunScriptSheet> {
  ScriptSummary? _script;
  bool _pickingDevices = false;
  String _query = '';
  final Set<String> _selected = <String>{};

  List<ScriptSummary> get _published {
    final String query = _query.trim().toLowerCase();
    return <ScriptSummary>[
      for (final ScriptSummary script in widget.scripts)
        if (script.publishedVersion != null &&
            (query.isEmpty ||
                script.name.toLowerCase().contains(query) ||
                (script.description ?? '').toLowerCase().contains(query)))
          script,
    ];
  }

  List<DeviceRow> get _devices {
    final List<DeviceRow> rows = List<DeviceRow>.of(widget.devices);
    rows.sort((DeviceRow a, DeviceRow b) {
      final int runnable =
          (deviceRunnable(b) ? 1 : 0) - (deviceRunnable(a) ? 1 : 0);
      return runnable != 0 ? runnable : a.displayName.compareTo(b.displayName);
    });
    return rows;
  }

  void _toggle(String id) {
    RcFeedback.selection();
    setState(() {
      if (!_selected.remove(id)) _selected.add(id);
    });
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return RcSheet(
      title: _pickingDevices
          ? '2 · ${l10n.runStepDevices}'
          : '1 · ${l10n.runStepScript}',
      child: _pickingDevices ? _deviceStep(l10n) : _scriptStep(l10n),
    );
  }

  Widget _scriptStep(AppLocalizations l10n) {
    final RcPalette palette = RcPalette.of(context);
    final List<ScriptSummary> scripts = _published;
    final bool none = widget.scripts.every(
      (ScriptSummary script) => script.publishedVersion == null,
    );
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        if (none)
          Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: RcSpace.x4,
              vertical: RcSpace.x8,
            ),
            child: Column(
              children: <Widget>[
                Text(
                  l10n.runNoScripts,
                  style: RcType.titleM.copyWith(color: palette.textPrimary),
                ),
                const SizedBox(height: RcSpace.x1),
                Text(
                  l10n.runNoScriptsBody,
                  textAlign: TextAlign.center,
                  style: RcType.body.copyWith(color: palette.textSecondary),
                ),
              ],
            ),
          )
        else ...<Widget>[
          Padding(
            padding: const EdgeInsets.fromLTRB(
              RcSpace.x4,
              RcSpace.x3,
              RcSpace.x4,
              RcSpace.x2,
            ),
            child: SearchField(
              key: const Key('run-script-search'),
              hint: l10n.runSearchScripts,
              onChanged: (String value) => setState(() => _query = value),
            ),
          ),
          Flexible(
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
              children: <Widget>[
                for (final ScriptSummary script in scripts)
                  _ScriptTile(
                    key: Key('script-${script.id}'),
                    script: script,
                    selected: _script?.id == script.id,
                    onTap: () {
                      RcFeedback.selection();
                      setState(() => _script = script);
                    },
                  ),
              ],
            ),
          ),
        ],
        Padding(
          padding: const EdgeInsets.fromLTRB(
            RcSpace.x4,
            RcSpace.x3,
            RcSpace.x4,
            0,
          ),
          child: RcPrimaryButton(
            key: const Key('run-script-next'),
            label: l10n.runNext,
            onPressed: _script == null
                ? null
                : () => setState(() => _pickingDevices = true),
          ),
        ),
      ],
    );
  }

  Widget _deviceStep(AppLocalizations l10n) {
    final RcPalette palette = RcPalette.of(context);
    final List<DeviceRow> devices = _devices;
    final List<String> runnable = <String>[
      for (final DeviceRow device in devices)
        if (deviceRunnable(device)) device.id,
    ];
    final bool all = runnable.isNotEmpty && runnable.every(_selected.contains);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Padding(
          padding: const EdgeInsets.fromLTRB(
            RcSpace.x1,
            RcSpace.x1,
            RcSpace.x2,
            RcSpace.x1,
          ),
          child: Row(
            children: <Widget>[
              IconButton(
                key: const Key('run-script-back'),
                onPressed: () => setState(() => _pickingDevices = false),
                icon: const Icon(Icons.chevron_left),
                tooltip: MaterialLocalizations.of(context).backButtonTooltip,
              ),
              Expanded(
                child: Text(
                  _script?.name ?? '',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: RcType.body.copyWith(color: palette.textSecondary),
                ),
              ),
              if (runnable.length > 1)
                TextButton(
                  key: const Key('run-select-all'),
                  onPressed: () => setState(() {
                    if (all) {
                      _selected.clear();
                    } else {
                      _selected.addAll(runnable);
                    }
                  }),
                  child: Text(all ? l10n.runClearAll : l10n.runSelectAll),
                ),
            ],
          ),
        ),
        if (runnable.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: RcSpace.x4),
            child: Text(
              l10n.runNoDevices,
              textAlign: TextAlign.center,
              style: RcType.body.copyWith(color: palette.textSecondary),
            ),
          ),
        Flexible(
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
            children: <Widget>[
              for (final DeviceRow device in devices)
                DevicePickTile(
                  key: Key('run-device-${device.id}'),
                  device: device,
                  selected: _selected.contains(device.id),
                  multi: true,
                  onTap: deviceRunnable(device)
                      ? () => _toggle(device.id)
                      : null,
                ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(
            RcSpace.x4,
            RcSpace.x3,
            RcSpace.x4,
            0,
          ),
          child: RcPrimaryButton(
            key: const Key('run-script-submit'),
            label: l10n.taskRunCount(_selected.length),
            onPressed: _selected.isEmpty
                ? null
                : () => Navigator.of(context).pop(
                    RunScriptChoice(
                      scriptId: _script!.id,
                      instanceIds: <String>[
                        for (final DeviceRow device in devices)
                          if (_selected.contains(device.id)) device.id,
                      ],
                    ),
                  ),
          ),
        ),
      ],
    );
  }
}

class _ScriptTile extends StatelessWidget {
  const _ScriptTile({
    required this.script,
    required this.selected,
    required this.onTap,
    super.key,
  });

  final ScriptSummary script;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final String? description = script.description;
    return Padding(
      padding: const EdgeInsets.only(bottom: RcSpace.x2),
      child: Material(
        color: selected ? palette.primaryContainer : palette.surfaceMuted,
        borderRadius: BorderRadius.circular(RcRadius.md),
        child: InkWell(
          borderRadius: BorderRadius.circular(RcRadius.md),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.all(RcSpace.x3),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(RcRadius.md),
              border: Border.all(
                color: selected ? palette.primary : Colors.transparent,
                width: 1.5,
              ),
            ),
            child: Row(
              children: <Widget>[
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Text(
                        script.name,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: RcType.body.copyWith(
                          color: selected
                              ? palette.onPrimaryContainer
                              : palette.textPrimary,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        <String>[
                          l10n.scriptVersion(script.publishedVersion ?? 0),
                          if (description != null && description.isNotEmpty)
                            description,
                        ].join(' · '),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: RcType.caption.copyWith(
                          color: selected
                              ? palette.onPrimaryContainer
                              : palette.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: RcSpace.x2),
                Icon(
                  selected ? Icons.check_circle : Icons.radio_button_unchecked,
                  color: selected ? palette.primary : palette.textTertiary,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A device row in a picker: the whole row is the tap target, the box or
/// radio is only its picture. [onTap] null = shown with why it is not
/// available.
class DevicePickTile extends StatelessWidget {
  const DevicePickTile({
    required this.device,
    required this.selected,
    required this.multi,
    required this.onTap,
    super.key,
  });

  final DeviceRow device;
  final bool selected;
  final bool multi;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final bool enabled = onTap != null;
    final String? reason = deviceUnavailableReason(l10n, device);
    final String release = device.androidRelease == null
        ? ''
        : 'Android ${device.androidRelease}';
    final IconData mark = multi
        ? (selected ? Icons.check_box : Icons.check_box_outline_blank)
        : (selected ? Icons.radio_button_checked : Icons.radio_button_off);
    return Opacity(
      opacity: enabled ? 1 : 0.5,
      child: InkWell(
        borderRadius: BorderRadius.circular(RcRadius.md),
        onTap: onTap,
        child: SizedBox(
          height: 60,
          child: Row(
            children: <Widget>[
              Icon(
                mark,
                color: selected ? palette.primary : palette.textTertiary,
              ),
              const SizedBox(width: RcSpace.x3),
              Expanded(
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Text(
                      device.displayName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: RcType.body.copyWith(color: palette.textPrimary),
                    ),
                    Text(
                      reason ?? release,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: RcType.caption.copyWith(
                        color: palette.textTertiary,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
