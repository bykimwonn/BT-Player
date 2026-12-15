import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, radius } from '../theme';

type Props = { children: React.ReactNode };
type State = { error: Error | null };

/**
 * Top-level render-error fence. A thrown render anywhere in the tree swaps to
 * this fallback instead of tearing down the whole app — the user taps RELOAD
 * and the subtree remounts. Complements the native uncaught-handler that
 * recovers from non-JS faults.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };
  private mounted = false;
  private navRetries = 0;

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidMount() {
    this.mounted = true;
  }

  componentWillUnmount() {
    this.mounted = false;
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.warn(
      '[BTPlayer] UI recovered from render error:',
      error?.message,
      (info?.componentStack ?? '').split('\n').slice(0, 6).join('\n'),
    );
    // Container-restore race (seen right after a native crash relaunch):
    // "Couldn't find a navigation object" while the navigator context is
    // briefly gone. It normally reappears within a moment — retry instead of
    // parking the user on the fallback screen. Bounded so a real fault still
    // stops on the RELOAD button.
    if (/navigation object|NavigationContainer/i.test(error?.message ?? '')) {
      this.navRetries += 1;
      if (this.navRetries <= 6) {
        setTimeout(() => {
          if (this.mounted && this.state.error) this.setState({ error: null });
        }, 900);
      }
    }
  }

  render() {
    if (this.state.error) {
      return (
        <View style={styles.wrap}>
          <Text style={styles.code}>UI RECOVERED</Text>
          <Text style={styles.msg} numberOfLines={5}>
            {String(this.state.error?.message ?? 'Unknown render error')}
          </Text>
          <Pressable style={styles.btn} onPress={() => this.setState({ error: null })}>
            <Text style={styles.btnText}>RELOAD SCREEN</Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 32,
  },
  code: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 2.4, color: colors.accent },
  msg: { fontFamily: fonts.monoRegular, fontSize: 11, color: colors.textDim, textAlign: 'center' },
  btn: {
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
  },
  btnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.6, color: colors.bg },
});
