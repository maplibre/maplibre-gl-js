uniform sampler2D u_image;
uniform highp vec2 u_step;
uniform highp float u_sigma;

in vec2 v_pos;

void main() {
    if (u_sigma < 0.01) {
        fragColor = vec4(texture(u_image, v_pos).r, 1.0, 1.0, 1.0);
        return;
    }

    // One direction of a separable Gaussian; normalised so that a flat area keeps its value. Each
    // pair of neighbouring taps on a side is read as one linearly filtered sample between them.
    int reach = min(int(ceil(3.0 * u_sigma)), 32);
    highp float k = -0.5 / (u_sigma * u_sigma);
    highp float sum = texture(u_image, v_pos).r;
    highp float total = 1.0;
    for (int i = 1; i <= reach; i += 2) {
        highp float a = float(i);
        highp float wa = exp(k * a * a);
        highp float wb = i + 1 <= reach ? exp(k * (a + 1.0) * (a + 1.0)) : 0.0;
        highp float w = wa + wb;
        highp float offset = a + wb / w;
        sum += w * (texture(u_image, v_pos + offset * u_step).r + texture(u_image, v_pos - offset * u_step).r);
        total += 2.0 * w;
    }

    fragColor = vec4(sum / total, 1.0, 1.0, 1.0);
}
