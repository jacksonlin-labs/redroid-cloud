enum NavMode { bar, side, ball, immersive }

NavMode navModeOf(String? value) {
  return switch (value) {
    'side' => NavMode.side,
    'ball' => NavMode.ball,
    'immersive' => NavMode.immersive,
    _ => NavMode.bar,
  };
}

String navModeName(NavMode mode) {
  return switch (mode) {
    NavMode.bar => 'bar',
    NavMode.side => 'side',
    NavMode.ball => 'ball',
    NavMode.immersive => 'immersive',
  };
}

/// Phones follow the cloud phone. A short side of 600 or more stays free.
bool locksOrientation(double shortestSide) => shortestSide < 600;
