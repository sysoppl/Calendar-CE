package pl.patrykpro.calendar;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.res.Configuration;
import android.util.TypedValue;
import android.view.ContextThemeWrapper;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * What the window's theme says on a light and on a dark system. The WebView answers the page's
 * {@code prefers-color-scheme} from {@code isLightTheme}, which is all "Follow the system" has to go by.
 */
@RunWith(AndroidJUnit4.class)
public class WindowThemeDeviceTest {

    /** The window's theme as it is on a system in this night mode. */
    private static TypedValue attribute(int night, int attribute) {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Configuration config = new Configuration(app.getResources().getConfiguration());
        config.uiMode = (config.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | night;
        Context themed = new ContextThemeWrapper(app.createConfigurationContext(config), R.style.AppTheme_NoActionBar);
        TypedValue value = new TypedValue();
        assertTrue(themed.getTheme().resolveAttribute(attribute, value, true));
        return value;
    }

    @Test
    @SdkSuppress(minSdkVersion = 29)
    public void isLightOnALightSystemAndDarkOnADarkOne() {
        assertTrue(attribute(Configuration.UI_MODE_NIGHT_NO, android.R.attr.isLightTheme).data != 0);
        assertEquals(0, attribute(Configuration.UI_MODE_NIGHT_YES, android.R.attr.isLightTheme).data);
    }

    @Test
    public void keepsTheLightFirstFrameOnBoth() {
        int surface = InstrumentationRegistry.getInstrumentation().getTargetContext().getColor(R.color.surface);
        for (int night : new int[] { Configuration.UI_MODE_NIGHT_NO, Configuration.UI_MODE_NIGHT_YES }) {
            assertEquals(surface, attribute(night, android.R.attr.windowBackground).data);
            assertTrue(attribute(night, android.R.attr.windowLightStatusBar).data != 0);
        }
    }
}
