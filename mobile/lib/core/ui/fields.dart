import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

class SearchField extends StatelessWidget {
  const SearchField({
    required this.hint,
    required this.onChanged,
    this.controller,
    super.key,
  });

  final String hint;
  final ValueChanged<String> onChanged;
  final TextEditingController? controller;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Semantics(
      textField: true,
      label: hint,
      child: SizedBox(
        height: 44,
        child: TextField(
          controller: controller,
          onChanged: onChanged,
          style: RcType.body.copyWith(color: palette.textPrimary),
          decoration: InputDecoration(
            hintText: hint,
            hintStyle: RcType.body.copyWith(color: palette.textTertiary),
            filled: true,
            fillColor: palette.surfaceMuted,
            prefixIcon: Icon(Icons.search, color: palette.textSecondary),
            contentPadding: const EdgeInsets.symmetric(vertical: 0),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(RcRadius.md),
              borderSide: BorderSide.none,
            ),
          ),
        ),
      ),
    );
  }
}

class SectionHeader extends StatelessWidget {
  const SectionHeader({required this.text, super.key});

  final String text;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: RcSpace.x6, bottom: RcSpace.x2),
      child: Text(
        text.toUpperCase(),
        style: RcType.label.copyWith(
          color: palette.textTertiary,
          letterSpacing: 0.2,
        ),
      ),
    );
  }
}
