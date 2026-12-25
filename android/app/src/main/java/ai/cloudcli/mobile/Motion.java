package ai.cloudcli.mobile;

import android.animation.AnimatorSet;
import android.animation.ObjectAnimator;
import android.animation.StateListAnimator;
import android.animation.ValueAnimator;
import android.transition.ChangeBounds;
import android.transition.Fade;
import android.transition.TransitionManager;
import android.transition.TransitionSet;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ViewAnimator;
import android.view.animation.PathInterpolator;

/** Short, local feedback for native CloudCLI surfaces. */
final class Motion {
    private static final long PRESS_IN_MS = 80;
    private static final long PRESS_OUT_MS = 130;
    private static final long PANEL_MS = 220;
    private static final PathInterpolator EASE_OUT = new PathInterpolator(0.2f, 0.7f, 0.25f, 1f);

    enum ButtonRole {
        ACTION(0.98f), ICON(0.97f), DISCLOSURE(0.99f);

        final float pressedScale;
        ButtonRole(float pressedScale) { this.pressedScale = pressedScale; }
    }

    private Motion() {}

    static void pressFeedback(View view) {
        pressFeedback(view, ButtonRole.ACTION);
    }

    static void pressFeedback(View view, ButtonRole role) {
        StateListAnimator states = new StateListAnimator();
        states.addState(new int[] {android.R.attr.state_enabled, android.R.attr.state_pressed}, scale(view, role.pressedScale, PRESS_IN_MS));
        states.addState(new int[0], scale(view, 1f, PRESS_OUT_MS));
        view.setStateListAnimator(states);
    }

    private static AnimatorSet scale(View view, float value, long duration) {
        AnimatorSet animator = new AnimatorSet();
        animator.playTogether(ObjectAnimator.ofFloat(view, View.SCALE_X, value),
                ObjectAnimator.ofFloat(view, View.SCALE_Y, value));
        animator.setDuration(duration);
        animator.setInterpolator(EASE_OUT);
        return animator;
    }

    static void showScreen(ViewAnimator screens, int index) {
        if (screens.getDisplayedChild() == index) return;
        reset(screens.getCurrentView());
        // Swap visibility synchronously. Only the incoming page moves.
        screens.setDisplayedChild(index);
        View page = screens.getCurrentView();
        reset(page);
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        page.setAlpha(0.88f);
        page.setTranslationY(5 * page.getResources().getDisplayMetrics().density);
        page.animate().alpha(1f).translationY(0f).setDuration(PANEL_MS)
                .setInterpolator(EASE_OUT).start();
    }

    private static void reset(View view) {
        view.animate().cancel();
        view.setAlpha(1f);
        view.setTranslationY(0f);
    }

    static void growMetric(View fill) {
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        fill.setPivotX(0);
        fill.setScaleX(0.15f);
        fill.animate().scaleX(1f).setDuration(320).setInterpolator(EASE_OUT).start();
    }

    static void revealResult(View label) {
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        label.animate().cancel();
        label.setAlpha(0.45f);
        label.animate().alpha(1f).setDuration(240).setInterpolator(EASE_OUT).start();
    }

    static void animateDisclosure(ViewGroup parent) {
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        TransitionSet transition = new TransitionSet()
                .addTransition(new ChangeBounds())
                .addTransition(new Fade());
        transition.setDuration(PANEL_MS);
        transition.setInterpolator(EASE_OUT);
        TransitionManager.beginDelayedTransition(parent, transition);
    }
}
