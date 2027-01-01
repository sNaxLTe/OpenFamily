import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from './Button';

// Server-side render (node env, no DOM): locks the target sizes and the API.
describe('Button target sizes', () => {
    it('keeps the md size at 44px on desktop too (no md:h-10 drop to 40px)', () => {
        const html = renderToStaticMarkup(<Button>Save</Button>);
        expect(html).toContain('h-11');
        expect(html).not.toContain('md:h-10');
    });

    it('preserves the other sizes', () => {
        expect(renderToStaticMarkup(<Button size="sm">S</Button>)).toContain('h-11 px-4');
        expect(renderToStaticMarkup(<Button size="lg">L</Button>)).toContain('h-12 px-6');
        expect(renderToStaticMarkup(<Button size="icon">I</Button>)).toContain('h-11 w-11');
    });

    it('preserves the API: variant, disabled, className merge and aria passthrough', () => {
        const html = renderToStaticMarkup(
            <Button variant="secondary" disabled className="mt-4" aria-label="Save changes">
                Save
            </Button>,
        );
        expect(html).toContain('btn-nexus');
        expect(html).toContain('btn-secondary');
        expect(html).toContain('disabled');
        expect(html).toContain('mt-4');
        expect(html).toContain('aria-label="Save changes"');
    });
});
