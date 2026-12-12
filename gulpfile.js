const gulp = require('gulp')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const nib = require('nib')
const $ = require('gulp-load-plugins')()
const browserSync = require('browser-sync').create()

const isProd = process.env.NODE_ENV === 'production'
const assetOutput = process.argv.includes('resume-assets') && process.env.RESUME_ASSET_OUTPUT || 'dist'
const chineseDataPath = 'data.yaml'
const englighDataPath = 'data-en.yaml'
const paths = {
  root: path.join(__dirname, '../'),
  src: path.join(__dirname, '../src/'),
  scripts: 'src/scripts/*.js',
  styles: 'src/styles/**/*.styl',
  assets: path.join(__dirname, '../src/assets'),
}

gulp.task('fonts', function() {
  console.log('----------Starting fonts-----------');

  return gulp.src([
      'node_modules/font-awesome/fonts/fontawesome-webfont.*'])
    .pipe(gulp.dest(path.join(assetOutput, 'fonts')))
    .pipe($.size())
})

gulp.task('scripts', () => {
  console.log('----------Starting scripts-----------');

  return gulp.src([
      'node_modules/jquery/dist/jquery.min.js',
      'node_modules/velocity-animate/velocity.js',
      paths.scripts
    ])
    .pipe($.uglify())
    .pipe($.concat({ path: 'scripts.js', stat: { mode: 0o666} }))
    .pipe(gulp.dest(path.join(assetOutput, 'assets')))
    .pipe($.size())
})

gulp.task('styles', () => {
  console.log('----------Starting styles-----------');

  return gulp.src([
      'node_modules/font-awesome/css/font-awesome.min.css',
      paths.styles
    ])
    .pipe($.stylus({ use: nib(), compress: true, import: ['nib']}))
    .pipe($.autoprefixer({
			browsers: ['last 2 versions'],
			cascade: false
		}))
    .pipe($.concat({ path: 'styles.css', stat: { mode: 0o666} }))
    .pipe(gulp.dest(path.join(assetOutput, 'assets')))
    .pipe($.size())
})

gulp.task('html', async () => {
  const nunjucks = require('nunjucks');
  const { publicViews } = require('./lib/public-resume.cjs');
  const env = nunjucks.configure('template', { autoescape: true });
  const assetVersion = crypto.createHash('sha256').update(Buffer.concat([
    fs.readFileSync('dist/assets/styles.css'), fs.readFileSync('dist/assets/scripts.js')
  ])).digest('hex').slice(0, 12);
  for (const { pages, templates, data } of publicViews()) {
    pages.forEach((page, i) => {
      fs.writeFileSync(path.join('dist', page), env.render(templates[i], { ...data, asset_version: assetVersion }));
    });
  }
})

gulp.task('images', () => {
  console.log('----------Starting images-----------');

  return gulp.src('src/assets/images/**/*')
    .pipe(gulp.dest(path.join(assetOutput, 'assets/images')))
    .pipe($.size())
})

gulp.task('watch', () => {
  if (isProd) {
    console.log('Skipping watch task in production environment');
    return Promise.resolve();
  }

  console.log('Starting watch task in development environment');

  browserSync.init({
    server: "./dist"
  });

  const watchTargets = [
    { path: paths.scripts, task: 'scripts' },
    { path: paths.styles, task: 'styles' },
    { path: ['template/*.html', 'profiles/*.json', chineseDataPath,englighDataPath], task: 'html' },
    { path: 'src/assets/images/**/*', task: 'images' },
    { path: ["dist/*.html", "dist/assets/*.*"], task: null }
  ];

  watchTargets.forEach(target => {
    if (target.task) {
      gulp.watch(target.path, gulp.series(target.task));
    } else {
      gulp.watch(target.path).on('change', browserSync.reload);
    }
  });

  return Promise.resolve();
});


// Tests need production assets, but must not create or overwrite source archives.
gulp.task('clean', async () => {
  fs.rmSync(path.join(__dirname, 'dist'), { recursive: true, force: true });
})
gulp.task('seal', async () => require('./lib/public-output.cjs').seal())
gulp.task('resume-assets', gulp.series('scripts', 'styles', 'fonts', 'images'))
gulp.task('build', gulp.series('clean', 'resume-assets', 'html', 'seal'))

gulp.task('default', gulp.series('build', 'watch'))
